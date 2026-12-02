package org.familyrewards.app;

import com.jcraft.jsch.ChannelDirectTCPIP;
import com.jcraft.jsch.JSch;
import com.jcraft.jsch.JSchException;
import com.jcraft.jsch.Session;

import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.Semaphore;

/** Passes TLS connections for the Rewards origin through the authenticated SSH endpoint. */
final class RelayProxy implements AutoCloseable {
    private static final String LOOPBACK = "127.0.0.1";
    private static final int CONNECT_TIMEOUT = 8000;
    private final RelayProfile profile;
    private final JSch ssh = new JSch();
    private final ServerSocket listener;
    private final ExecutorService workers = Executors.newCachedThreadPool();
    private final Set<Socket> clients = ConcurrentHashMap.newKeySet();
    private final Semaphore slots = new Semaphore(12);
    private volatile Session session;
    private volatile boolean closed;

    RelayProxy(RelayProfile profile) throws IOException, JSchException {
        this.profile = profile;
        ssh.setKnownHosts(new ByteArrayInputStream((profile.knownHost + "\n").getBytes(StandardCharsets.US_ASCII)));
        ssh.addIdentity("family-rewards-phone", profile.privateKey.getBytes(StandardCharsets.US_ASCII), null, null);
        listener = new ServerSocket(0, 12, InetAddress.getByName(LOOPBACK));
        workers.execute(this::accept);
    }

    String proxyUrl() {
        return "http://" + LOOPBACK + ":" + listener.getLocalPort();
    }

    Proxy httpProxy() {
        return new Proxy(Proxy.Type.HTTP, new InetSocketAddress(LOOPBACK, listener.getLocalPort()));
    }

    private synchronized Session connect() throws JSchException {
        if (closed) throw new JSchException("Relay is closed");
        if (session != null && session.isConnected()) return session;
        Session candidate = ssh.getSession(profile.user, profile.server, 22);
        candidate.setConfig("StrictHostKeyChecking", "yes");
        candidate.setConfig("PreferredAuthentications", "publickey");
        candidate.setConfig("server_host_key", "ecdsa-sha2-nistp256");
        candidate.setConfig("kex", "ecdh-sha2-nistp256");
        candidate.setConfig("cipher.c2s", "aes128-ctr,aes256-ctr");
        candidate.setConfig("cipher.s2c", "aes128-ctr,aes256-ctr");
        candidate.setConfig("mac.c2s", "hmac-sha2-256-etm@openssh.com,hmac-sha2-256");
        candidate.setConfig("mac.s2c", "hmac-sha2-256-etm@openssh.com,hmac-sha2-256");
        candidate.setServerAliveInterval(15000);
        candidate.setServerAliveCountMax(2);
        candidate.connect(CONNECT_TIMEOUT);
        if (closed) {
            candidate.disconnect();
            throw new JSchException("Relay is closed");
        }
        session = candidate;
        return session;
    }

    private void accept() {
        while (!closed) {
            Socket socket;
            try { socket = listener.accept(); }
            catch (IOException error) { return; }
            if (!slots.tryAcquire()) {
                closeClient(socket);
                continue;
            }
            clients.add(socket);
            try {
                workers.execute(() -> {
                    try { tunnel(socket); }
                    finally {
                        closeClient(socket);
                        slots.release();
                    }
                });
            } catch (RejectedExecutionException error) {
                closeClient(socket);
                slots.release();
            }
        }
    }

    private void tunnel(Socket socket) {
        ChannelDirectTCPIP channel = null;
        try {
            socket.setSoTimeout(CONNECT_TIMEOUT);
            InputStream client = new BufferedInputStream(socket.getInputStream());
            OutputStream response = socket.getOutputStream();
            String request = readLine(client);
            String[] target = request.split(" ");
            if (target.length != 3 || !"CONNECT".equals(target[0]) || !profile.authority.equalsIgnoreCase(target[1])) {
                reply(response, "403 Forbidden");
                return;
            }
            int headerLength = request.length();
            for (String line; !(line = readLine(client)).isEmpty(); ) {
                headerLength += line.length() + 2;
                if (headerLength > 8192) throw new IOException("Proxy request too large");
            }
            InputStream remoteInput;
            OutputStream remoteOutput;
            try {
                channel = (ChannelDirectTCPIP) connect().openChannel("direct-tcpip");
                channel.setHost(LOOPBACK);
                channel.setPort(13210);
                channel.setOrgIPAddress(LOOPBACK);
                channel.setOrgPort(socket.getPort());
                remoteInput = channel.getInputStream();
                remoteOutput = channel.getOutputStream();
                channel.connect(CONNECT_TIMEOUT);
            } catch (JSchException error) {
                reply(response, "502 Bad Gateway");
                return;
            }
            reply(response, "200 Connection Established");
            socket.setSoTimeout(0);
            ChannelDirectTCPIP upstream = channel;
            workers.execute(() -> {
                try (OutputStream output = remoteOutput) { copy(client, output); }
                catch (IOException ignored) { upstream.disconnect(); }
            });
            try (InputStream input = remoteInput) { copy(input, response); }
        } catch (IOException | RejectedExecutionException ignored) {
            // The client handles network failures with a retry screen.
        } finally {
            if (channel != null) channel.disconnect();
        }
    }

    private static String readLine(InputStream input) throws IOException {
        ByteArrayOutputStream line = new ByteArrayOutputStream();
        for (int index = 0; index < 8192; index++) {
            int next = input.read();
            if (next == -1) break;
            if (next == '\n') return new String(line.toByteArray(), StandardCharsets.US_ASCII);
            if (next != '\r') line.write(next);
        }
        throw new IOException("Incomplete proxy request");
    }

    private static void reply(OutputStream output, String status) throws IOException {
        output.write(("HTTP/1.1 " + status + "\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
        output.flush();
    }

    private static void copy(InputStream input, OutputStream output) throws IOException {
        byte[] buffer = new byte[16384];
        for (int count; (count = input.read(buffer)) != -1; ) {
            output.write(buffer, 0, count);
            output.flush();
        }
    }

    private void closeClient(Socket socket) {
        clients.remove(socket);
        try { socket.close(); } catch (IOException ignored) { }
    }

    @Override public void close() {
        closed = true;
        try { listener.close(); } catch (IOException ignored) { }
        for (Socket socket : clients) closeClient(socket);
        Session connected = session;
        if (connected != null) connected.disconnect();
        workers.shutdownNow();
    }
}
