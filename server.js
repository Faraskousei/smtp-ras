const http = require("node:http");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");

require("dotenv").config();

const { sendMail, verifyAccount } = require("./src/smtp");
const { buildEmailHtml, buildPlainText, personalize } = require("./src/template");
const { parseRecipientsFile } = require("./src/importer");
const { getEmailIssue } = require("./src/emailValidation");
const { createSentEmail, getInboxEmail, initEmailDb, listInboxEmails, listThreads } = require("./src/emailDb");
const { markInboxRead, startImapPolling, syncInbox } = require("./src/imapService");

const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_DIR = path.join(ROOT, "data");
const CONFIG_FILE = path.join(DATA_DIR, "config.json");

const defaultConfig = {
  campaign: {
    subject: "Undangan Fasilitasi Pembuatan QRIS",
    senderName: "PANPEL CFD PKL 2026",
    themeColor: "#2563eb",
    smtpAccountId: "system",
    customMessage:
      "Sehubungan dengan Program dari Pemerintah Kabupaten Bogor dalam implementasi Smart City berbasis teknologi, bersama ini kami mengundang Bapak/Ibu untuk hadir pada :\n\nHari / Tanggal: Rabu, 29 April 2026\nWaktu : 10.00 WIB - Selesai\nTempat : Ruang Rapat Dinas Perdagangan dan Perindustrian Kabupaten Bogor\nAcara : Fasilitasi Pembuatan QRIS Oleh Bank BJB",
  },
  recipients: [
    {
      name: "Faras",
      email: "faraskousei42@gmail.com",
      codeId: "PKL-001",
      category: "Cake & kue basah",
      address: "Bogor",
      linkDrive: "https://drive.google.com/",
    },
  ],
  smtpAccounts: [
    {
      id: "system",
      label: "Notifikasi Sistem",
      host: "",
      port: 587,
      secure: false,
      startTls: true,
      username: "",
      password: "",
      fromEmail: "",
      replyTo: "",
    },
  ],
};

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
};

async function ensureConfig() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  if (!fsSync.existsSync(CONFIG_FILE)) {
    await fs.writeFile(CONFIG_FILE, JSON.stringify(defaultConfig, null, 2));
  }
}

async function readConfig() {
  await ensureConfig();
  try {
    const raw = await fs.readFile(CONFIG_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return mergeConfig(parsed);
  } catch (error) {
    return structuredClone(defaultConfig);
  }
}

function mergeConfig(config) {
  const merged = {
    campaign: { ...defaultConfig.campaign, ...(config.campaign || {}) },
    recipients: Array.isArray(config.recipients)
      ? config.recipients
      : structuredClone(defaultConfig.recipients),
    smtpAccounts: Array.isArray(config.smtpAccounts)
      ? config.smtpAccounts
      : structuredClone(defaultConfig.smtpAccounts),
  };
  merged.smtpAccounts = ensureEnvSmtpAccount(merged.smtpAccounts);
  return merged;
}

function envBool(value, fallback = false) {
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function ensureEnvSmtpAccount(accounts) {
  const list = Array.isArray(accounts) && accounts.length ? accounts : structuredClone(defaultConfig.smtpAccounts);
  const hasEnvSmtp = process.env.SMTP_HOST || process.env.SMTP_USER || process.env.SMTP_PASS || process.env.SMTP_FROM;
  if (!hasEnvSmtp) return list;

  const first = list[0] || {};
  return [
    applyEnvSmtpAccount({
      ...first,
      id: first.id || "system",
      label: first.label || "SMTP dari .env",
    }),
    ...list.slice(1),
  ];
}

function applyEnvSmtpAccount(account) {
  const port = Number(process.env.SMTP_PORT || account.port || 587);
  const secure = process.env.SMTP_SECURE
    ? envBool(process.env.SMTP_SECURE, false)
    : Boolean(account.secure) || port === 465;
  const username = process.env.SMTP_USER || account.username || "";
  const fromEmail = process.env.SMTP_FROM || account.fromEmail || username;

  return {
    ...account,
    label: account.label || "SMTP dari .env",
    host: process.env.SMTP_HOST || account.host || "",
    port,
    secure,
    startTls: process.env.SMTP_STARTTLS ? envBool(process.env.SMTP_STARTTLS, true) : account.startTls !== false,
    username,
    password: process.env.SMTP_PASS || account.password || "",
    fromEmail,
    replyTo: process.env.SMTP_REPLY_TO || account.replyTo || fromEmail,
  };
}

function publicConfig(config) {
  return {
    ...config,
    smtpAccounts: config.smtpAccounts.map((account) => ({
      ...account,
      password: "",
    })),
  };
}

async function saveConfig(config) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const safeConfig = publicConfig(mergeConfig(config || {}));
  await fs.writeFile(CONFIG_FILE, JSON.stringify(safeConfig, null, 2));
  return safeConfig;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 5 * 1024 * 1024) {
        reject(new Error("Payload terlalu besar."));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!body) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch (error) {
        reject(new Error("Format JSON tidak valid."));
      }
    });
    req.on("error", reject);
  });
}

function findAccount(config, accountId) {
  const selectedId = accountId || config.campaign.smtpAccountId;
  return applyEnvSmtpAccount(config.smtpAccounts.find((account) => account.id === selectedId) || config.smtpAccounts[0]);
}

function validateAccount(account) {
  const missing = [];
  if (!account) missing.push("akun SMTP");
  if (!account?.host) missing.push("host SMTP");
  if (!account?.port) missing.push("port SMTP");
  if (!account?.fromEmail && !account?.username) missing.push("email pengirim");
  if (account?.username && !account?.password) missing.push("password SMTP");
  return missing;
}

function validateRecipient(recipient) {
  const missing = [];
  if (!recipient?.name) missing.push("nama penerima");
  if (!recipient?.email) missing.push("email penerima");
  const emailIssue = recipient?.email ? getEmailIssue(recipient.email) : "";
  if (emailIssue) missing.push(`format email (${emailIssue})`);
  return missing;
}

function buildMail({ account, campaign, recipient }) {
  const themeColor = campaign.themeColor || "#2563eb";
  const subject = personalize(campaign.subject || "Notifikasi", recipient);
  return {
    fromName: campaign.senderName || account.label || "Notifikasi Sistem",
    fromEmail: account.fromEmail || account.username,
    replyTo: account.replyTo || account.fromEmail || account.username,
    to: recipient.email,
    subject,
    html: buildEmailHtml({ campaign, recipient, themeColor }),
    text: buildPlainText({ campaign, recipient }),
  };
}

async function handleApi(req, res, pathname) {
  if (req.method === "GET" && pathname === "/api/config") {
    sendJson(res, 200, publicConfig(await readConfig()));
    return;
  }

  if (req.method === "POST" && pathname === "/api/config") {
    const body = await readBody(req);
    const saved = await saveConfig(body);
    sendJson(res, 200, saved);
    return;
  }

  if (req.method === "POST" && pathname === "/api/import/recipients") {
    const body = await readBody(req);
    const recipients = parseRecipientsFile(body);
    sendJson(res, 200, {
      ok: true,
      recipients,
      imported: recipients.length,
    });
    return;
  }

  if (req.method === "POST" && pathname === "/api/smtp/verify") {
    const body = await readBody(req);
    const config = mergeConfig(body.config || (await readConfig()));
    const account = applyEnvSmtpAccount(body.account || findAccount(config, body.accountId));
    const missing = validateAccount(account);
    if (missing.length) {
      sendJson(res, 400, { ok: false, error: `Lengkapi ${missing.join(", ")}.` });
      return;
    }
    await verifyAccount(account);
    sendJson(res, 200, { ok: true, message: "Koneksi SMTP berhasil." });
    return;
  }

  if (req.method === "POST" && pathname === "/api/smtp/test") {
    const body = await readBody(req);
    const config = mergeConfig(body.config || (await readConfig()));
    const campaign = { ...config.campaign, ...(body.campaign || {}) };
    const account = applyEnvSmtpAccount(body.account || findAccount(config, campaign.smtpAccountId));
    const recipient = body.recipient || config.recipients[0];
    const missing = [...validateAccount(account), ...validateRecipient(recipient)];
    if (missing.length) {
      sendJson(res, 400, { ok: false, error: `Lengkapi ${missing.join(", ")}.` });
      return;
    }
    const mail = buildMail({ account, campaign, recipient });
    const result = await sendMail(account, mail);
    await createSentEmail({
      to: recipient.email,
      subject: mail.subject,
      body: mail.text || mail.html || "",
      message_id: result.messageId,
      status: "sent",
    });
    sendJson(res, 200, { ok: true, message: `Test email terkirim ke ${recipient.email}.`, messageId: result.messageId });
    return;
  }

  if (req.method === "POST" && pathname === "/api/campaign/send-one") {
    const body = await readBody(req);
    const config = mergeConfig(body.config || (await readConfig()));
    const campaign = { ...config.campaign, ...(body.campaign || {}) };
    const account = applyEnvSmtpAccount(body.account || findAccount(config, campaign.smtpAccountId));
    const recipient = body.recipient;
    const missing = [...validateAccount(account), ...validateRecipient(recipient)];
    if (missing.length) {
      sendJson(res, 400, { ok: false, error: `Lengkapi ${missing.join(", ")}.` });
      return;
    }
    const mail = buildMail({ account, campaign, recipient });
    const result = await sendMail(account, mail);
    await createSentEmail({
      to: recipient.email,
      subject: mail.subject,
      body: mail.text || mail.html || "",
      message_id: result.messageId,
      status: "sent",
    });
    sendJson(res, 200, { ok: true, message: `Email terkirim ke ${recipient.email}.`, messageId: result.messageId });
    return;
  }

  if (req.method === "POST" && pathname === "/api/campaign/send") {
    const body = await readBody(req);
    const config = mergeConfig(body.config || (await readConfig()));
    const campaign = { ...config.campaign, ...(body.campaign || {}) };
    const account = applyEnvSmtpAccount(body.account || findAccount(config, campaign.smtpAccountId));
    const recipients = Array.isArray(body.recipients) ? body.recipients : config.recipients;
    const accountMissing = validateAccount(account);
    if (accountMissing.length) {
      sendJson(res, 400, { ok: false, error: `Lengkapi ${accountMissing.join(", ")}.` });
      return;
    }

    const filledRecipients = recipients.filter((recipient) =>
      Object.values(recipient || {}).some((value) => String(value || "").trim()),
    );
    const invalidRecipients = filledRecipients
      .map((recipient, index) => ({
        index: index + 1,
        email: recipient.email || "-",
        errors: validateRecipient(recipient),
      }))
      .filter((item) => item.errors.length);
    if (invalidRecipients.length) {
      const details = invalidRecipients
        .slice(0, 5)
        .map((item) => `baris ${item.index} (${item.email}): ${item.errors.join(", ")}`)
        .join("; ");
      sendJson(res, 400, { ok: false, error: `Perbaiki data penerima dulu: ${details}.` });
      return;
    }

    const validRecipients = filledRecipients.filter((recipient) => validateRecipient(recipient).length === 0);
    if (!validRecipients.length) {
      sendJson(res, 400, { ok: false, error: "Minimal 1 penerima dengan nama dan email wajib diisi." });
      return;
    }

    const delayMs = Math.min(Math.max(Number(body.delayMs || 500), 0), 5000);
    const results = [];
    for (const recipient of validRecipients) {
      try {
        const mail = buildMail({ account, campaign, recipient });
        const result = await sendMail(account, mail);
        await createSentEmail({
          to: recipient.email,
          subject: mail.subject,
          body: mail.text || mail.html || "",
          message_id: result.messageId,
          status: "sent",
        });
        results.push({ email: recipient.email, ok: true, messageId: result.messageId });
      } catch (error) {
        results.push({ email: recipient.email, ok: false, error: error.message });
      }
      if (delayMs) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    sendJson(res, 200, {
      ok: results.every((result) => result.ok),
      sent: results.filter((result) => result.ok).length,
      failed: results.filter((result) => !result.ok).length,
      results,
    });
    return;
  }

  if (req.method === "GET" && pathname === "/api/emails/inbox") {
    const url = new URL(req.url, `http://${req.headers.host}`);
    sendJson(res, 200, {
      ok: true,
      emails: await listInboxEmails(url.searchParams.get("filter") || "all"),
    });
    return;
  }

  const inboxDetailMatch = pathname.match(/^\/api\/emails\/inbox\/(\d+)$/);
  if (req.method === "GET" && inboxDetailMatch) {
    const email = await getInboxEmail(inboxDetailMatch[1]);
    if (!email) {
      sendJson(res, 404, { ok: false, error: "Email inbox tidak ditemukan." });
      return;
    }
    sendJson(res, 200, { ok: true, email });
    return;
  }

  const inboxReadMatch = pathname.match(/^\/api\/emails\/inbox\/(\d+)\/read$/);
  if (req.method === "POST" && inboxReadMatch) {
    const result = await markInboxRead(inboxReadMatch[1], true);
    if (!result) {
      sendJson(res, 404, { ok: false, error: "Email inbox tidak ditemukan." });
      return;
    }
    sendJson(res, 200, { ok: true, ...result });
    return;
  }

  if (req.method === "POST" && pathname === "/api/emails/sync") {
    const body = await readBody(req);
    const result = await syncInbox({
      limit: body.limit || 50,
      onlyRelated: body.onlyRelated || false,
    });
    sendJson(res, 200, result);
    return;
  }

  if (req.method === "GET" && pathname === "/api/emails/threads") {
    sendJson(res, 200, {
      ok: true,
      threads: await listThreads(),
    });
    return;
  }

  sendJson(res, 404, { ok: false, error: "Endpoint tidak ditemukan." });
}

async function serveStatic(req, res, pathname) {
  const safePath = pathname === "/" ? "/index.html" : pathname;
  const resolved = path.normalize(path.join(PUBLIC_DIR, safePath));
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  try {
    const stat = await fs.stat(resolved);
    if (!stat.isFile()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      "Content-Type": mimeTypes[ext] || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    fsSync.createReadStream(resolved).pipe(res);
  } catch (error) {
    res.writeHead(404);
    res.end("Not found");
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url.pathname);
      return;
    }
    await serveStatic(req, res, decodeURIComponent(url.pathname));
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error.message || "Terjadi kesalahan server." });
  }
});

Promise.all([ensureConfig(), initEmailDb()])
  .then(() => {
    server.listen(PORT, () => {
      console.log(`SMTP dashboard berjalan di http://localhost:${PORT}`);
      startImapPolling();
    });
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
