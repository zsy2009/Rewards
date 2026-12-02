package org.familyrewards.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.provider.DocumentsContract;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.SslErrorHandler;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.webkit.ProxyConfig;
import androidx.webkit.ProxyController;
import androidx.webkit.WebViewFeature;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Proxy;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.crypto.AEADBadTagException;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLException;

public final class RewardsActivity extends Activity {
    private static final int PICK_UPLOAD = 21;
    private static final int SAVE_ATTACHMENT = 22;
    private static final int PICK_RELAY = 23;
    private static final int SAVE_UPDATE = 24;
    private static final long MAX_ATTACHMENT = 10L * 1024 * 1024;
    private static final int PAPER = Color.rgb(245, 246, 240);
    private static final int INK = Color.rgb(31, 51, 41);
    private static final int GREEN = Color.rgb(37, 90, 70);
    private static final Pattern UTF8_FILENAME = Pattern.compile("(?:^|;)\\s*filename\\*=UTF-8''([^;]+)", Pattern.CASE_INSENSITIVE);

    private final ExecutorService network = Executors.newFixedThreadPool(2);
    private FrameLayout root;
    private ScrollView panel;
    private WebView web;
    private String origin;
    private String page;
    private String downloadUrl;
    private boolean loadingPage;
    private boolean settingsPage;
    private boolean resetHistory;
    private int connectionAttempt;
    private ValueCallback<Uri[]> upload;
    private byte[] activationProfile;
    private RelayProfile relayProfile;
    private RelayProxy relay;
    private boolean startupUpdateChecked;
    private boolean updateFailureShown;
    private AppUpdate pendingUpdate;

    @Override public void onCreate(Bundle savedState) {
        super.onCreate(savedState);
        root = new FrameLayout(this);
        root.setBackgroundColor(PAPER);
        setContentView(root);
        applySystemInsets();

        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        configureWebView();

        origin = RewardsAddress.serverOrigin(getPreferences(MODE_PRIVATE).getString("origin", ""));
        String profile = getPreferences(MODE_PRIVATE).getString("relay", "");
        if (!profile.isEmpty()) {
            try { relayProfile = new RelayProfile(profile); }
            catch (JSONException error) { origin = null; }
        }
        if (savedState != null && sameOrigin(savedState.getString("download"))
                && RewardsAddress.isAttachment(RewardsAddress.parse(savedState.getString("download")))) downloadUrl = savedState.getString("download");
        String restoredPage = savedState == null ? null : savedState.getString("page");
        String previousEntry = getPreferences(MODE_PRIVATE).getString("entry", "/");
        if ("/admin/".equals(previousEntry)) previousEntry = "/";
        loadActivationProfile();
        if (origin != null) {
            connect(origin, sameOrigin(restoredPage) ? restoredPage : origin + previousEntry, relayProfile);
        } else if (activationProfile != null) {
            showActivationForm();
        } else {
            String defaultOrigin = RewardsAddress.serverOrigin(getString(R.string.default_origin));
            if (defaultOrigin == null) showConnectionForm();
            else connect(defaultOrigin, defaultOrigin + "/", null);
        }
    }

    private void applySystemInsets() {
        if (Build.VERSION.SDK_INT < 30) return;
        getWindow().setDecorFitsSystemWindows(false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        getWindow().getInsetsController().setSystemBarsAppearance(
                WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS,
                WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            android.graphics.Insets safe = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
            return WindowInsets.CONSUMED;
        });
    }

    @SuppressWarnings("deprecation")
    private void configureWebView() {
        web.setBackgroundColor(PAPER);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        String versionTag = "FamilyRewardsAndroid/1.0";
        try {
            PackageInfo installed = getPackageManager().getPackageInfo(getPackageName(), 0);
            versionTag = "FamilyRewardsAndroid/" + installed.versionName + " FamilyRewardsBuild/" + installed.versionCode;
        } catch (PackageManager.NameNotFoundException ignored) {
            // The web page can still show its own version.
        }
        settings.setUserAgentString(settings.getUserAgentString() + " " + versionTag);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);

        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (!request.isForMainFrame()) return true;
                Uri wanted = request.getUrl();
                if (sameOrigin(wanted.toString())) return false;
                if (!request.hasGesture() || !sameOrigin(view.getUrl())) return true;
                if ("rewards-app://settings".equals(wanted.toString())) showConnectionForm();
                else if ("rewards-app://open-link".equals(wanted.toString())) showSharedLinkForm();
                else if ("https".equals(wanted.getScheme())) openInBrowser(wanted);
                return true;
            }

            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                if (sameOrigin(url)) page = url;
            }

            @Override public void onPageCommitVisible(WebView view, String url) {
                if (!sameOrigin(url)) return;
                String path = RewardsAddress.parse(url).getPath();
                if ("/".equals(path) || "/parent/".equals(path) || "/reading/".equals(path)) {
                    getPreferences(MODE_PRIVATE).edit().putString("entry", path).apply();
                }
                if (resetHistory) {
                    view.clearHistory();
                    resetHistory = false;
                }
                if (loadingPage) {
                    loadingPage = false;
                    clearPanel();
                }
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && (panel == null || loadingPage) && sameOrigin(request.getUrl().toString())) {
                    showConnectionError("请检查网络和运行家庭积分的电脑。", request.getUrl().toString());
                }
            }

            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame() && (panel == null || loadingPage) && sameOrigin(request.getUrl().toString())) {
                    showConnectionError("服务器返回 HTTP " + response.getStatusCode() + "。", request.getUrl().toString());
                }
            }

            @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
                if ((panel == null || loadingPage) && error.getUrl().equals(page)) showConnectionError("无法验证服务器的 HTTPS 证书。", page);
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (!sameOrigin(view.getUrl()) || params.getMode() == FileChooserParams.MODE_SAVE) return false;
                if (upload != null) upload.onReceiveValue(null);
                upload = callback;
                try {
                    startActivityForResult(params.createIntent().setAction(Intent.ACTION_OPEN_DOCUMENT), PICK_UPLOAD);
                } catch (ActivityNotFoundException error) {
                    upload = null;
                    callback.onReceiveValue(null);
                    toast("手机上找不到文件选择器。");
                }
                return true;
            }
        });
        web.setDownloadListener((url, userAgent, disposition, mime, size) -> chooseAttachmentDestination(url, disposition, mime));
    }

    private boolean sameOrigin(String url) {
        return url != null && origin != null && origin.equals(RewardsAddress.originOf(RewardsAddress.parse(url)));
    }

    private void connect(String targetOrigin, String targetPage, RelayProfile targetRelay) {
        int attempt = ++connectionAttempt;
        settingsPage = false;
        loadingPage = false;
        web.stopLoading();
        if (targetRelay != null && !WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
            showRetry("请先更新手机的 Android System WebView。", () -> connect(targetOrigin, targetPage, targetRelay));
            return;
        }
        LinearLayout status = showPanel("正在连接家庭积分", "连接成功后将打开登录页或上次使用的页面。");
        ProgressBar progress = new ProgressBar(this);
        LinearLayout.LayoutParams dimensions = new LinearLayout.LayoutParams(dp(32), dp(32));
        dimensions.topMargin = dp(24);
        status.addView(progress, dimensions);
        action(status, "连接设置", this::showConnectionForm, false);
        network.execute(() -> {
            RelayProxy candidate = null;
            String problem;
            try {
                if (targetRelay != null) candidate = new RelayProxy(targetRelay);
                problem = probe(targetOrigin, candidate == null ? null : candidate.httpProxy());
            } catch (Exception error) {
                problem = "暂时无法建立连接，请联系管理家庭积分的家人。";
            }
            if (problem != null && candidate != null) {
                candidate.close();
                candidate = null;
            }
            RelayProxy nextRelay = candidate;
            String issue = problem;
            runOnUiThread(() -> {
                if (isDestroyed() || attempt != connectionAttempt) {
                    if (nextRelay != null) nextRelay.close();
                    return;
                }
                if (issue != null) {
                    showRetry(issue, () -> connect(targetOrigin, targetPage, targetRelay));
                    if (origin != null) showUpdateCheckFailure();
                    return;
                }
                applyWebProxy(nextRelay, () -> {
                    if (isDestroyed() || attempt != connectionAttempt) {
                        if (nextRelay != null) nextRelay.close();
                        return;
                    }
                    if (relay != null) relay.close();
                    relay = nextRelay;
                    relayProfile = targetRelay;
                    resetHistory = !targetOrigin.equals(origin);
                    origin = targetOrigin;
                    getPreferences(MODE_PRIVATE).edit().putString("origin", origin)
                            .putString("relay", targetRelay == null ? "" : targetRelay.contents).apply();
                    openPage(targetPage);
                    checkForUpdate(attempt, targetOrigin, nextRelay == null ? null : nextRelay.httpProxy());
                });
            });
        });
    }

    private void applyWebProxy(RelayProxy proxy, Runnable ready) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
            ready.run();
        } else if (proxy == null) {
            ProxyController.getInstance().clearProxyOverride(this::runOnUiThread, ready);
        } else {
            ProxyConfig configuration = new ProxyConfig.Builder().addProxyRule(proxy.proxyUrl()).build();
            ProxyController.getInstance().setProxyOverride(configuration, this::runOnUiThread, ready);
        }
    }

    private static String probe(String targetOrigin, Proxy proxy) {
        HttpsURLConnection connection = null;
        try {
            connection = connection(targetOrigin + "/api/session", proxy);
            if (connection.getResponseCode() != 200 || !hasContentType(connection, "application/json")) {
                return "家庭积分服务暂时没有响应，请联系管理家庭积分的家人。";
            }
            try (InputStream input = connection.getInputStream()) {
                byte[] response = new byte[4096];
                int length = 0;
                while (length < response.length) {
                    int count = input.read(response, length, response.length - length);
                    if (count == -1) break;
                    length += count;
                }
                JSONObject result = new JSONObject(new String(response, 0, length, StandardCharsets.UTF_8));
                if (!result.has("user") || !(result.opt("needsSetup") instanceof Boolean)) return "该地址未返回家庭积分的登录状态。";
            }
            return null;
        } catch (SSLException error) {
            return "无法验证服务器的 HTTPS 证书。";
        } catch (Exception error) {
            return "请确认手机能上网，再点「重试」。如果仍无法连接，请联系管理家庭积分的家人。";
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static HttpsURLConnection connection(String url, Proxy proxy) throws IOException {
        java.net.URL destination = URI.create(url).toURL();
        HttpsURLConnection connection = (HttpsURLConnection) (proxy == null ? destination.openConnection() : destination.openConnection(proxy));
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(8000);
        connection.setReadTimeout(15000);
        return connection;
    }

    static boolean hasContentType(HttpsURLConnection connection, String type) {
        String header = connection.getContentType();
        return header != null && type.equalsIgnoreCase(header.split(";", 2)[0].trim());
    }

    @SuppressWarnings("deprecation")
    private void checkForUpdate(int attempt, String targetOrigin, Proxy proxy) {
        if (startupUpdateChecked) return;
        network.execute(() -> {
            AppUpdate update = null;
            boolean failed = false;
            HttpsURLConnection request = null;
            try {
                int installedVersion = getPackageManager().getPackageInfo(getPackageName(), 0).versionCode;
                request = connection(targetOrigin + AppUpdate.CHECK_PATH, proxy);
                request.setUseCaches(false);
                request.setConnectTimeout(5000);
                request.setReadTimeout(5000);
                update = AppUpdate.readNotice(request, installedVersion);
            } catch (IOException | JSONException | PackageManager.NameNotFoundException | SecurityException error) {
                failed = true;
            } finally {
                if (request != null) request.disconnect();
            }
            AppUpdate available = update;
            boolean checkFailed = failed;
            runOnUiThread(() -> {
                if (isDestroyed() || isFinishing() || attempt != connectionAttempt) return;
                if (checkFailed) showUpdateCheckFailure();
                startupUpdateChecked = true;
                if (available != null) showUpdateNotice(available);
            });
        });
    }

    private void showUpdateCheckFailure() {
        if (startupUpdateChecked || updateFailureShown) return;
        updateFailureShown = true;
        toast("检查更新失败");
    }

    private void showUpdateNotice(AppUpdate update) {
        String message = "家庭积分 " + update.versionName;
        if (!update.notes.isEmpty()) message += "\n\n" + update.notes;
        new AlertDialog.Builder(this).setTitle("发现新版本").setMessage(message)
                .setNegativeButton("稍后", null)
                .setPositiveButton("下载更新", (dialog, button) -> chooseUpdateDestination(update))
                .show();
    }

    private void chooseUpdateDestination(AppUpdate update) {
        Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(AppUpdate.APK_TYPE).putExtra(Intent.EXTRA_TITLE, "家庭积分-" + update.versionName + ".apk");
        pendingUpdate = update;
        try {
            startActivityForResult(save, SAVE_UPDATE);
        } catch (ActivityNotFoundException error) {
            pendingUpdate = null;
            toast("手机上找不到文件保存位置。");
        }
    }

    private void saveUpdate(AppUpdate update, String targetOrigin, Proxy proxy, Uri destination) {
        HttpsURLConnection request = null;
        File temporary = null;
        String message;
        try {
            request = connection(targetOrigin + update.apkPath(), proxy);
            request.setUseCaches(false);
            temporary = File.createTempFile("rewards-update-", ".apk", getCacheDir());
            update.download(request, temporary);
            update.verifyPackage(getPackageManager(), getPackageName(), temporary);
            try (InputStream input = new FileInputStream(temporary);
                 OutputStream output = getContentResolver().openOutputStream(destination, "wt")) {
                if (output == null) throw new IOException("Cannot open destination");
                byte[] buffer = new byte[16384];
                for (int count; (count = input.read(buffer)) != -1; ) output.write(buffer, 0, count);
            }
            message = "已保存安装包，请在「文件」中打开并安装。";
        } catch (IOException | NoSuchAlgorithmException | PackageManager.NameNotFoundException | RuntimeException error) {
            removeIncompleteUpdate(destination);
            message = "下载更新失败，请重新打开 App 后重试。";
        } finally {
            if (request != null) request.disconnect();
            if (temporary != null) temporary.delete();
        }
        String outcome = message;
        runOnUiThread(() -> toast(outcome));
    }

    private void removeIncompleteUpdate(Uri destination) {
        try { DocumentsContract.deleteDocument(getContentResolver(), destination); }
        catch (IOException | RuntimeException ignored) { }
    }

    private void openPage(String target) {
        page = target;
        loadingPage = true;
        web.setVisibility(View.VISIBLE);
        web.loadUrl(target);
    }

    private void loadActivationProfile() {
        try {
            if (!Arrays.asList(getAssets().list("")).contains(RelayActivation.ASSET)) return;
            try (InputStream input = getAssets().open(RelayActivation.ASSET)) {
                activationProfile = RelayActivation.read(input);
            }
        } catch (IOException error) {
            toast("开通版配置无法读取，请向家人索取新的安装包。");
        }
    }

    private void configureConnection() {
        ++connectionAttempt;
        settingsPage = true;
        loadingPage = false;
        web.stopLoading();
    }

    private void showActivationForm() {
        configureConnection();
        LinearLayout form = showPanel("开通家庭积分", "复制家人发来的开通码，再点「开通」。");
        EditText code = new EditText(this);
        code.setSingleLine(true);
        code.setHint("也可以在这里输入开通码");
        code.setContentDescription("开通码");
        code.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        code.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        code.setSaveEnabled(false);
        addWithMargin(form, code, 16);
        action(form, "开通", () -> {
            if (!code.getText().toString().trim().isEmpty()) {
                activate(code, code.getText());
                return;
            }
            ClipboardManager clipboard = getSystemService(ClipboardManager.class);
            ClipData clip = clipboard == null ? null : clipboard.getPrimaryClip();
            CharSequence text = clip == null || clip.getItemCount() == 0 ? null : clip.getItemAt(0).getText();
            if (text == null) code.setError("请复制家人发来的开通码，或填在这里。");
            else activate(code, text);
        }, true);
        action(form, "其他连接方式", this::showConnectionForm, false);
    }

    private void activate(EditText field, CharSequence code) {
        RelayProfile profile;
        try {
            profile = RelayActivation.open(activationProfile, code.toString());
        } catch (IllegalArgumentException error) {
            field.setError("请粘贴或输入完整的开通码。");
            return;
        } catch (AEADBadTagException error) {
            field.setError("请使用家人发来、与这个安装包配套的开通码。");
            return;
        } catch (GeneralSecurityException | JSONException error) {
            field.setError("开通失败，请向家人索取新的安装包。");
            return;
        }
        field.setText("");
        getSystemService(InputMethodManager.class).hideSoftInputFromWindow(field.getWindowToken(), 0);
        connect(profile.origin, profile.origin + "/", profile);
    }

    private void showConnectionForm() {
        configureConnection();
        String summary = relayProfile == null ? "导入连接文件，或填写家庭积分的 HTTPS 地址。" : "当前中转 " + relayProfile.server;
        LinearLayout form = showPanel("连接设置", summary);
        if (activationProfile != null) action(form, "用开通码连接", this::showActivationForm, true);
        action(form, "导入阿里云连接", this::chooseRelayProfile, activationProfile == null);
        EditText address = new EditText(this);
        address.setSingleLine(true);
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setHint("https://rewards.example.com");
        address.setContentDescription("服务器地址");
        address.setText(origin == null ? getString(R.string.default_origin) : origin);
        addWithMargin(form, address, 16);
        action(form, "使用 HTTPS 直连", () -> {
            String value = RewardsAddress.serverOrigin(address.getText().toString());
            if (value == null) {
                address.setError("请输入完整的 HTTPS 地址，可包含端口。");
                return;
            }
            ((InputMethodManager) getSystemService(INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(address.getWindowToken(), 0);
            connect(value, value.equals(origin) && sameOrigin(page) ? page : value + "/", null);
        }, false);
        if (origin != null) action(form, "返回家庭积分", this::returnToApp, false);
    }

    private void chooseRelayProfile() {
        try {
            Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
            startActivityForResult(picker, PICK_RELAY);
        } catch (ActivityNotFoundException error) {
            toast("手机上找不到文件选择器。");
        }
    }

    private void readRelayProfile(Uri file) {
        network.execute(() -> {
            try (InputStream input = getContentResolver().openInputStream(file)) {
                if (input == null) throw new IOException("Cannot open file");
                byte[] value = new byte[RelayProfile.MAX_BYTES + 1];
                int length = 0;
                while (length < value.length) {
                    int count = input.read(value, length, value.length - length);
                    if (count == -1) break;
                    length += count;
                }
                if (length == value.length) throw new IOException("Profile too large");
                RelayProfile imported = new RelayProfile(new String(value, 0, length, StandardCharsets.UTF_8).replaceFirst("^\uFEFF", ""));
                runOnUiThread(() -> {
                    if (!isDestroyed()) connect(imported.origin, imported.origin + "/", imported);
                });
            } catch (IOException | JSONException | SecurityException error) {
                runOnUiThread(() -> toast("无法读取连接文件，请选择家庭积分生成的 JSON 文件。"));
            }
        });
    }

    private void showSharedLinkForm() {
        EditText link = new EditText(this);
        link.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_VARIATION_URI);
        link.setHint("粘贴邀请链接或兑换通知文字");
        link.setContentDescription("邀请或兑换链接");
        LinearLayout wrap = new LinearLayout(this);
        wrap.setPadding(dp(24), dp(6), dp(24), 0);
        wrap.addView(link, new LinearLayout.LayoutParams(-1, -2));
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("打开邀请或兑换链接")
                .setView(wrap).setNegativeButton("取消", null).setPositiveButton("打开", null).create();
        dialog.setOnShowListener(unused -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            String target = RewardsAddress.sharedLink(link.getText().toString(), origin);
            if (target == null) link.setError("请粘贴来自当前服务器的有效链接。");
            else {
                dialog.dismiss();
                web.loadUrl(target);
            }
        }));
        dialog.show();
    }

    private void showConnectionError(String message, String failedPage) {
        loadingPage = false;
        String retryPage = sameOrigin(failedPage) ? failedPage : origin + "/";
        showRetry(message, () -> connect(origin, retryPage, relayProfile));
    }

    private void showRetry(String message, Runnable retry) {
        LinearLayout actions = showPanel("暂时无法连接", message);
        action(actions, "重试", retry, true);
        action(actions, "连接设置", this::showConnectionForm, false);
    }

    private void returnToApp() {
        connect(origin, sameOrigin(page) ? page : origin + "/", relayProfile);
    }

    private LinearLayout showPanel(String title, String detail) {
        if (panel != null) root.removeView(panel);
        web.setVisibility(View.INVISIBLE);
        panel = new ScrollView(this);
        panel.setFillViewport(true);
        panel.setBackgroundColor(PAPER);
        root.addView(panel, new FrameLayout.LayoutParams(-1, -1));

        LinearLayout center = new LinearLayout(this);
        center.setGravity(Gravity.CENTER);
        center.setPadding(dp(24), dp(24), dp(24), dp(24));
        panel.addView(center, new ScrollView.LayoutParams(-1, -1));

        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        int width = Math.min(dp(400), getResources().getDisplayMetrics().widthPixels - dp(48));
        center.addView(content, new LinearLayout.LayoutParams(Math.max(dp(160), width), -2));
        ImageView logo = new ImageView(this);
        logo.setImageResource(R.drawable.ic_rewards);
        content.addView(logo, new LinearLayout.LayoutParams(dp(52), dp(52)));
        TextView heading = label(title, 27, INK);
        heading.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        addWithMargin(content, heading, 20);
        addWithMargin(content, label(detail, 16, Color.rgb(93, 108, 98)), 8);
        return content;
    }

    private TextView label(String text, int size, int color) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(size);
        view.setTextColor(color);
        return view;
    }

    private void action(LinearLayout content, String title, Runnable execute, boolean primary) {
        Button button = new Button(this);
        button.setText(title);
        button.setAllCaps(false);
        button.setMinHeight(dp(49));
        if (primary) {
            button.setBackgroundTintList(ColorStateList.valueOf(GREEN));
            button.setTextColor(Color.WHITE);
        } else button.setTextColor(GREEN);
        button.setOnClickListener(view -> execute.run());
        addWithMargin(content, button, 9);
    }

    private void addWithMargin(LinearLayout parent, View view, int margin) {
        LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(-1, -2);
        layout.topMargin = dp(margin);
        parent.addView(view, layout);
    }

    private void clearPanel() {
        if (panel != null) root.removeView(panel);
        panel = null;
        web.setVisibility(View.VISIBLE);
    }

    private int dp(int amount) {
        return Math.round(amount * getResources().getDisplayMetrics().density);
    }

    private void openInBrowser(Uri url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException error) {
            toast("手机上找不到可打开此链接的浏览器。");
        }
    }

    private void chooseAttachmentDestination(String url, String disposition, String mime) {
        if (downloadUrl != null || !sameOrigin(url) || !RewardsAddress.isAttachment(RewardsAddress.parse(url))) return;
        String filename = URLUtil.guessFileName(url, disposition, mime);
        Matcher encoded = UTF8_FILENAME.matcher(disposition == null ? "" : disposition);
        if (encoded.find()) {
            try { filename = URLDecoder.decode(encoded.group(1), "UTF-8"); }
            catch (IllegalArgumentException | IOException ignored) { }
        }
        filename = filename.replaceAll("[\\p{Cntrl}/\\\\]", "_");
        Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("application/octet-stream").putExtra(Intent.EXTRA_TITLE, filename);
        downloadUrl = url;
        try {
            startActivityForResult(save, SAVE_ATTACHMENT);
        } catch (ActivityNotFoundException error) {
            downloadUrl = null;
            toast("手机上找不到文件保存位置。");
        }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == PICK_UPLOAD && upload != null) {
            Uri[] choices = WebChromeClient.FileChooserParams.parseResult(result, data);
            ArrayList<Uri> readable = new ArrayList<>();
            if (choices != null) {
                for (Uri uri : choices) {
                    if (uri != null && "content".equals(uri.getScheme()) && !getPackageName().equals(uri.getAuthority())
                            && checkUriPermission(uri, android.os.Process.myPid(), android.os.Process.myUid(),
                                    Intent.FLAG_GRANT_READ_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED) readable.add(uri);
                }
            }
            if (choices != null && choices.length > 0 && readable.isEmpty()) toast("无法读取该文件，请从系统文件列表重新选择。");
            upload.onReceiveValue(readable.isEmpty() ? null : readable.toArray(new Uri[0]));
            upload = null;
        } else if (request == SAVE_ATTACHMENT) {
            String url = downloadUrl;
            downloadUrl = null;
            if (result == RESULT_OK && data != null && data.getData() != null && sameOrigin(url)) {
                String cookie = CookieManager.getInstance().getCookie(url);
                Uri destination = data.getData();
                Proxy proxy = relay == null ? null : relay.httpProxy();
                network.execute(() -> saveAttachment(url, cookie, destination, proxy));
            }
        } else if (request == SAVE_UPDATE) {
            AppUpdate update = pendingUpdate;
            pendingUpdate = null;
            Uri destination = data == null ? null : data.getData();
            if (result != RESULT_OK || destination == null || !"content".equals(destination.getScheme())) return;
            if (update == null || origin == null) {
                removeIncompleteUpdate(destination);
                toast("下载未完成，请重新打开 App 后重试。");
                return;
            }
            String targetOrigin = origin;
            Proxy proxy = relay == null ? null : relay.httpProxy();
            toast("正在下载更新…");
            network.execute(() -> saveUpdate(update, targetOrigin, proxy, destination));
        } else if (request == PICK_RELAY && result == RESULT_OK && data != null && data.getData() != null
                && "content".equals(data.getData().getScheme())) {
            readRelayProfile(data.getData());
        }
    }

    private void saveAttachment(String url, String cookie, Uri destination, Proxy proxy) {
        HttpsURLConnection connection = null;
        String message = "附件已保存。";
        try {
            connection = connection(url, proxy);
            if (cookie != null) connection.setRequestProperty("Cookie", cookie);
            if (connection.getResponseCode() != 200 || !hasContentType(connection, "application/octet-stream")) {
                throw new IOException("Unexpected download response");
            }
            try (InputStream input = connection.getInputStream(); OutputStream output = getContentResolver().openOutputStream(destination, "wt")) {
                if (output == null) throw new IOException("Cannot open destination");
                byte[] buffer = new byte[16384];
                long total = 0;
                for (int count; (count = input.read(buffer)) != -1; ) {
                    total += count;
                    if (total > MAX_ATTACHMENT) throw new IOException("Attachment too large");
                    output.write(buffer, 0, count);
                }
            }
        } catch (IOException | SecurityException error) {
            message = "附件未完整保存，请返回任务记录重试。";
        } finally {
            if (connection != null) connection.disconnect();
        }
        String outcome = message;
        runOnUiThread(() -> toast(outcome));
    }

    private void toast(String message) {
        if (!isDestroyed()) Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
    }

    @Override public void onBackPressed() {
        if (panel != null && settingsPage && origin != null) {
            returnToApp();
            return;
        }
        if (panel != null || !sameOrigin(web.getUrl())) {
            super.onBackPressed();
            return;
        }
        web.evaluateJavascript("(() => {const d = document.querySelector('dialog[open]'); if (d) {d.close(); return true;} return !document.dispatchEvent(new Event('rewards-app-back', {cancelable:true}));})()", handled -> {
            if ("true".equals(handled) || isFinishing()) return;
            android.webkit.WebBackForwardList history = web.copyBackForwardList();
            int current = history.getCurrentIndex();
            if (current > 0 && sameOrigin(history.getItemAtIndex(current - 1).getUrl())) web.goBack();
            else super.onBackPressed();
        });
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putString("page", web.getUrl());
        state.putString("download", downloadUrl);
    }

    @Override protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }

    @Override protected void onPause() {
        web.onPause();
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override protected void onDestroy() {
        if (upload != null) upload.onReceiveValue(null);
        if (relay != null) relay.close();
        network.shutdownNow();
        root.removeView(web);
        web.destroy();
        super.onDestroy();
    }
}
