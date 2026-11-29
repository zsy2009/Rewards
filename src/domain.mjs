export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const chinaDate = new Intl.DateTimeFormat('en', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});
const chinaTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function today(at = new Date()) {
  const parts = Object.fromEntries(chinaDate.formatToParts(at).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function completionTime(at) {
  return chinaTime.format(at);
}
