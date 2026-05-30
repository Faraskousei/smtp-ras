const crypto = require("node:crypto");

const {
  getInboxEmail,
  listInboxEmails,
  markInboxEmailRead,
  normalizeMessageId,
  normalizeReferences,
  upsertInboxEmail,
} = require("./emailDb");

let isSyncing = false;
let pollTimer = null;
let missingConfigLogged = false;

function envBool(value, fallback = false) {
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function getImapConfig() {
  const config = {
    host: process.env.IMAP_HOST || "",
    port: Number(process.env.IMAP_PORT || 993),
    secure: envBool(process.env.IMAP_SECURE, true),
    user: process.env.IMAP_USER || "",
    pass: process.env.IMAP_PASS || "",
  };
  const missing = [];
  if (!config.host) missing.push("IMAP_HOST");
  if (!config.port) missing.push("IMAP_PORT");
  if (!config.user) missing.push("IMAP_USER");
  if (!config.pass) missing.push("IMAP_PASS");
  return { config, missing };
}

function safeRequireImap() {
  try {
    return {
      ImapFlow: require("imapflow").ImapFlow,
      simpleParser: require("mailparser").simpleParser,
    };
  } catch (error) {
    throw new Error(`Dependency IMAP belum siap. Jalankan npm install. Detail: ${error.message}`);
  }
}

function stripHtml(html) {
  return String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function addressFirst(addressObject) {
  const item = addressObject?.value?.[0] || {};
  return {
    name: item.name || "",
    email: item.address || "",
  };
}

function addressesText(addressObject) {
  return addressObject?.value?.map((item) => item.address).filter(Boolean).join(", ") || "";
}

function fallbackMessageId({ fromEmail, subject, receivedAt, uid }) {
  const hash = crypto
    .createHash("sha256")
    .update(`${fromEmail || ""}|${subject || ""}|${receivedAt || ""}|${uid || ""}`)
    .digest("hex")
    .slice(0, 32);
  return `fallback-${hash}`;
}

function buildInboxRow({ parsed, message, mailbox }) {
  const from = addressFirst(parsed.from);
  const receivedAt = (parsed.date || message.internalDate || new Date()).toISOString();
  const subject = parsed.subject || message.envelope?.subject || "(Tanpa subject)";
  const bodyHtml = typeof parsed.html === "string" ? parsed.html : "";
  const bodyText = parsed.text || stripHtml(bodyHtml);
  const messageId = normalizeMessageId(parsed.messageId) || fallbackMessageId({
    fromEmail: from.email,
    subject,
    receivedAt,
    uid: message.uid,
  });

  return {
    from_email: from.email,
    from_name: from.name,
    to_email: addressesText(parsed.to) || addressesText(message.envelope?.to),
    subject,
    body_text: bodyText || bodyHtml || "",
    body_html: bodyHtml,
    message_id: messageId,
    in_reply_to: normalizeMessageId(parsed.inReplyTo),
    references: normalizeReferences(parsed.references),
    is_read: message.flags?.has("\\Seen") || message.flags?.has("\\seen") || false,
    received_at: receivedAt,
    imap_uid: message.uid || null,
    mailbox,
  };
}

async function syncInbox(options = {}) {
  if (isSyncing) {
    return { ok: true, skipped: true, message: "Sync IMAP masih berjalan." };
  }

  const { config, missing } = getImapConfig();
  if (missing.length) {
    throw new Error(`Konfigurasi IMAP belum lengkap: ${missing.join(", ")}.`);
  }

  const { ImapFlow, simpleParser } = safeRequireImap();
  const limit = Math.min(Math.max(Number(options.limit || 50), 1), 200);
  const onlyRelated = Boolean(options.onlyRelated);
  const mailboxName = options.mailbox || "INBOX";
  const client = new ImapFlow({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: {
      user: config.user,
      pass: config.pass,
    },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
    logger: false,
  });

  isSyncing = true;
  let lock;
  const stats = { scanned: 0, inserted: 0, updated: 0, related: 0, skipped: 0 };

  try {
    await client.connect();
    lock = await client.getMailboxLock(mailboxName);
    const exists = client.mailbox?.exists || 0;
    if (!exists) return { ok: true, ...stats };

    const start = Math.max(1, exists - limit + 1);
    for await (const message of client.fetch(`${start}:*`, {
      envelope: true,
      flags: true,
      internalDate: true,
      source: true,
      uid: true,
    })) {
      stats.scanned += 1;
      try {
        const parsed = await simpleParser(message.source || Buffer.alloc(0));
        const row = buildInboxRow({ parsed, message, mailbox: mailboxName });
        const hasReferences = Boolean(row.in_reply_to || row.references.length);
        if (onlyRelated && !hasReferences) {
          stats.skipped += 1;
          continue;
        }

        const result = await upsertInboxEmail(row);
        if (result.inserted) stats.inserted += 1;
        else stats.updated += 1;
        if (result.sentEmail) stats.related += 1;
      } catch (error) {
        stats.skipped += 1;
        console.error(`[IMAP] Gagal parsing email UID ${message.uid || "-"}: ${error.message}`);
      }
    }

    return { ok: true, ...stats };
  } catch (error) {
    console.error(`[IMAP] Sync gagal: ${error.message}`);
    const errorText = `${error.code || ""} ${error.message || ""}`;
    const shouldRetry = !options._retry && /timeout|timed out|closed|econnreset|etimedout/i.test(errorText);
    if (shouldRetry) {
      console.error("[IMAP] Mencoba reconnect sekali setelah koneksi timeout/terputus.");
      if (lock) {
        lock.release();
        lock = null;
      }
      try {
        await client.logout();
      } catch (logoutError) {
        // Ignore cleanup errors before retrying with a fresh connection.
      }
      isSyncing = false;
      return syncInbox({ ...options, _retry: true });
    }
    throw error;
  } finally {
    if (lock) lock.release();
    try {
      await client.logout();
    } catch (error) {
      // Ignore logout errors after a broken socket; the next poll creates a fresh connection.
    }
    isSyncing = false;
  }
}

async function markRemoteRead(inboxId) {
  const email = await getInboxEmail(inboxId);
  if (!email?.imap_uid) return { ok: true, remote: false };

  const { config, missing } = getImapConfig();
  if (missing.length) return { ok: true, remote: false, warning: `IMAP belum lengkap: ${missing.join(", ")}` };

  const { ImapFlow } = safeRequireImap();
  const client = new ImapFlow({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: {
      user: config.user,
      pass: config.pass,
    },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
    logger: false,
  });

  let lock;
  try {
    await client.connect();
    lock = await client.getMailboxLock(email.mailbox || "INBOX");
    await client.messageFlagsAdd(String(email.imap_uid), ["\\Seen"], { uid: true });
    return { ok: true, remote: true };
  } catch (error) {
    console.error(`[IMAP] Gagal mark as read remote untuk email ${inboxId}: ${error.message}`);
    return { ok: true, remote: false, warning: error.message };
  } finally {
    if (lock) lock.release();
    try {
      await client.logout();
    } catch (error) {
      // Ignore logout cleanup errors.
    }
  }
}

async function markInboxRead(id, isRead = true) {
  const email = await markInboxEmailRead(id, isRead);
  if (!email) return null;
  const remote = isRead ? await markRemoteRead(id) : { ok: true, remote: false };
  return { email, remote };
}

function startImapPolling(options = {}) {
  const intervalMs = Math.min(Math.max(Number(options.intervalMs || process.env.IMAP_POLL_INTERVAL_MS || 45000), 30000), 60000);
  const { missing } = getImapConfig();
  if (missing.length) {
    if (!missingConfigLogged) {
      console.log(`[IMAP] Polling nonaktif, konfigurasi belum lengkap: ${missing.join(", ")}.`);
      missingConfigLogged = true;
    }
    return null;
  }

  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    syncInbox({ limit: Number(process.env.IMAP_SYNC_LIMIT || 50) }).catch(() => {});
  }, intervalMs);
  pollTimer.unref?.();
  console.log(`[IMAP] Polling aktif setiap ${Math.round(intervalMs / 1000)} detik.`);
  return pollTimer;
}

module.exports = {
  getImapConfig,
  listInboxEmails,
  markInboxRead,
  startImapPolling,
  syncInbox,
};
