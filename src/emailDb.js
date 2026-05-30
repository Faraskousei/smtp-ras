const fs = require("node:fs/promises");
const path = require("node:path");

const DB_FILE = path.join(__dirname, "..", "data", "email-db.json");

const emptyDb = {
  meta: {
    nextIds: {
      emails_sent: 1,
      emails_inbox: 1,
      email_threads: 1,
    },
  },
  emails_sent: [],
  emails_inbox: [],
  email_threads: [],
};

let queue = Promise.resolve();

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function nowIso() {
  return new Date().toISOString();
}

function normalizeMessageId(value) {
  return String(value || "")
    .trim()
    .replace(/^<+|>+$/g, "")
    .toLowerCase();
}

function normalizeReferences(value) {
  if (Array.isArray(value)) {
    return value.map(normalizeMessageId).filter(Boolean);
  }
  return String(value || "")
    .match(/<[^>]+>|[^\s]+/g)
    ?.map(normalizeMessageId)
    .filter(Boolean) || [];
}

async function readDb() {
  try {
    const raw = await fs.readFile(DB_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return {
      meta: {
        nextIds: {
          ...emptyDb.meta.nextIds,
          ...(parsed.meta?.nextIds || {}),
        },
      },
      emails_sent: Array.isArray(parsed.emails_sent) ? parsed.emails_sent : [],
      emails_inbox: Array.isArray(parsed.emails_inbox) ? parsed.emails_inbox : [],
      email_threads: Array.isArray(parsed.email_threads) ? parsed.email_threads : [],
    };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return clone(emptyDb);
  }
}

async function writeDb(db) {
  await fs.mkdir(path.dirname(DB_FILE), { recursive: true });
  await fs.writeFile(DB_FILE, JSON.stringify(db, null, 2));
}

function withDb(mutator) {
  const next = queue.then(async () => {
    const db = await readDb();
    const result = await mutator(db);
    await writeDb(db);
    return result;
  });
  queue = next.catch(() => {});
  return next;
}

function nextId(db, table) {
  const id = db.meta.nextIds[table] || 1;
  db.meta.nextIds[table] = id + 1;
  return id;
}

async function initEmailDb() {
  await withDb(async () => null);
}

async function createSentEmail(input) {
  return withDb(async (db) => {
    const messageId = normalizeMessageId(input.message_id);
    const existing = messageId
      ? db.emails_sent.find((email) => normalizeMessageId(email.message_id) === messageId)
      : null;
    if (existing) return clone(existing);

    const row = {
      id: nextId(db, "emails_sent"),
      to: input.to || "",
      subject: input.subject || "",
      body: input.body || "",
      message_id: messageId,
      status: input.status || "sent",
      created_at: input.created_at || nowIso(),
    };
    db.emails_sent.push(row);
    return clone(row);
  });
}

async function findSentByMessageReferences(values) {
  const references = normalizeReferences(values);
  if (!references.length) return null;
  const db = await readDb();
  const found = db.emails_sent.find((sent) => references.includes(normalizeMessageId(sent.message_id)));
  return found ? clone(found) : null;
}

function findSentByMessageReferencesInDb(db, values) {
  const references = normalizeReferences(values);
  if (!references.length) return null;
  return db.emails_sent.find((sent) => references.includes(normalizeMessageId(sent.message_id))) || null;
}

async function upsertInboxEmail(input) {
  return withDb(async (db) => {
    const messageId = normalizeMessageId(input.message_id);
    const existing = db.emails_inbox.find((email) => normalizeMessageId(email.message_id) === messageId);
    const common = {
      from_email: input.from_email || "",
      from_name: input.from_name || "",
      to_email: input.to_email || "",
      subject: input.subject || "",
      body_text: input.body_text || "",
      body_html: input.body_html || "",
      message_id: messageId,
      in_reply_to: normalizeMessageId(input.in_reply_to),
      references: normalizeReferences(input.references),
      is_read: Boolean(input.is_read),
      received_at: input.received_at || nowIso(),
      imap_uid: input.imap_uid || null,
      mailbox: input.mailbox || "INBOX",
    };

    if (existing) {
      Object.assign(existing, common);
      const sent = findSentByMessageReferencesInDb(db, [common.in_reply_to, ...common.references]);
      if (sent) ensureThread(db, sent, existing);
      return { inserted: false, email: clone(existing), sentEmail: sent ? clone(sent) : null };
    }

    const row = {
      id: nextId(db, "emails_inbox"),
      ...common,
      created_at: input.created_at || nowIso(),
    };
    db.emails_inbox.push(row);

    const sent = findSentByMessageReferencesInDb(db, [row.in_reply_to, ...row.references]);
    if (sent) ensureThread(db, sent, row);

    return { inserted: true, email: clone(row), sentEmail: sent ? clone(sent) : null };
  });
}

function ensureThread(db, sentEmail, inboxEmail) {
  const existing = db.email_threads.find((thread) => thread.inbox_email_id === inboxEmail.id);
  const lastMessageAt = inboxEmail.received_at || nowIso();
  if (existing) {
    existing.sent_email_id = sentEmail.id;
    existing.subject = inboxEmail.subject || sentEmail.subject || existing.subject;
    existing.last_message_at = lastMessageAt;
    return existing;
  }

  const row = {
    id: nextId(db, "email_threads"),
    sent_email_id: sentEmail.id,
    inbox_email_id: inboxEmail.id,
    subject: inboxEmail.subject || sentEmail.subject || "",
    last_message_at: lastMessageAt,
    created_at: nowIso(),
  };
  db.email_threads.push(row);
  return row;
}

async function listInboxEmails(filter = "all") {
  const db = await readDb();
  const relatedIds = new Set(db.email_threads.map((thread) => thread.inbox_email_id));
  let rows = db.emails_inbox;

  if (filter === "unread") rows = rows.filter((email) => !email.is_read);
  if (filter === "read") rows = rows.filter((email) => email.is_read);
  if (filter === "related") rows = rows.filter((email) => relatedIds.has(email.id));

  return clone(
    rows
      .map((email) => ({
        ...email,
        is_related: relatedIds.has(email.id),
      }))
      .sort((a, b) => new Date(b.received_at) - new Date(a.received_at)),
  );
}

async function getInboxEmail(id) {
  const db = await readDb();
  const numericId = Number(id);
  const relatedIds = new Set(db.email_threads.map((thread) => thread.inbox_email_id));
  const email = db.emails_inbox.find((item) => item.id === numericId);
  return email ? clone({ ...email, is_related: relatedIds.has(email.id) }) : null;
}

async function markInboxEmailRead(id, isRead = true) {
  return withDb(async (db) => {
    const numericId = Number(id);
    const email = db.emails_inbox.find((item) => item.id === numericId);
    if (!email) return null;
    email.is_read = Boolean(isRead);
    return clone(email);
  });
}

async function listThreads() {
  const db = await readDb();
  return clone(
    db.email_threads
      .map((thread) => ({
        ...thread,
        sent_email: db.emails_sent.find((email) => email.id === thread.sent_email_id) || null,
        inbox_email: db.emails_inbox.find((email) => email.id === thread.inbox_email_id) || null,
      }))
      .sort((a, b) => new Date(b.last_message_at) - new Date(a.last_message_at)),
  );
}

module.exports = {
  createSentEmail,
  findSentByMessageReferences,
  getInboxEmail,
  initEmailDb,
  listInboxEmails,
  listThreads,
  markInboxEmailRead,
  normalizeMessageId,
  normalizeReferences,
  upsertInboxEmail,
};
