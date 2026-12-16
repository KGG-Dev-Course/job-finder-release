// An email as Gmail's API sends it: RFC 5322 text (headers, a UTF-8 plain-text body, an attachment),
// base64url-encoded. Header values never keep line breaks (no header injection).

const enc = new TextEncoder();

/** Bytes -> base64 (in chunks: no call-stack limit on big attachments). */
export function b64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export const b64url = (bytes) => b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** base64url text -> string in `charset` (UTF-8 by default). */
export function fromB64url(data, charset = "utf-8") {
  const bin = atob(String(data).replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

const oneLine = (s) => String(s ?? "").replace(/[\r\n]+/g, " ").trim();
/** A header value: as is when plain ASCII, else an encoded word. */
const word = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(enc.encode(s))}?=`);
const wrap = (s) => s.replace(/.{1,76}/g, "$&\r\n").trimEnd();

/** "Jane Doe" <jane@x.com>, or just the address. */
function mailbox(name, address) {
  const n = oneLine(name).replace(/["\\]/g, "");
  if (!n) return oneLine(address);
  return /^[\x20-\x7e]*$/.test(n) ? `"${n}" <${oneLine(address)}>` : `${word(n)} <${oneLine(address)}>`;
}

/**
 * { from, fromName?, to, subject, body, file?: { name, type, base64 }, inReplyTo?, references? } -> the
 * raw message, base64url. inReplyTo / references: the Message-ID(s) of the email it replies to.
 */
export function buildRaw({ from, fromName, to, subject, body, file, inReplyTo, references }) {
  const head = [
    `From: ${mailbox(fromName, from)}`,
    `To: ${oneLine(to)}`,
    `Subject: ${word(oneLine(subject))}`,
    `Date: ${new Date().toUTCString()}`,
    ...(oneLine(inReplyTo) ? [`In-Reply-To: ${oneLine(inReplyTo)}`] : []),
    ...(oneLine(references) ? [`References: ${oneLine(references).slice(0, 4000)}`] : []),
    "MIME-Version: 1.0",
  ];
  const text = [
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    wrap(b64(enc.encode(String(body || "").replace(/\r?\n/g, "\r\n")))),
  ].join("\r\n");
  let msg;
  if (!file?.base64) {
    msg = [...head, text].join("\r\n");
  } else {
    const boundary = `mailbox_${crypto.randomUUID().replace(/-/g, "")}`;
    const name = word(oneLine(file.name || "resume").replace(/"/g, ""));
    msg = [
      ...head,
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      text,
      `--${boundary}`,
      `Content-Type: ${oneLine(file.type) || "application/octet-stream"}; name="${name}"`,
      `Content-Disposition: attachment; filename="${name}"`,
      "Content-Transfer-Encoding: base64",
      "",
      wrap(String(file.base64).replace(/\s+/g, "")),
      `--${boundary}--`,
      "",
    ].join("\r\n");
  }
  return b64url(enc.encode(msg));
}
