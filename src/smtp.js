const net = require("node:net");
const tls = require("node:tls");
const crypto = require("node:crypto");

function createReader(socket) {
  let buffer = "";
  const waiters = [];

  function parseResponse() {
    const lines = buffer.split(/\r?\n/);
    if (lines.length < 2) return null;

    const completeLines = lines.slice(0, -1);
    let start = -1;
    let code = "";
    for (let i = 0; i < completeLines.length; i += 1) {
      const match = completeLines[i].match(/^(\d{3})([ -])/);
      if (!match) continue;
      if (start === -1) {
        start = i;
        code = match[1];
      }
      if (match[1] === code && match[2] === " ") {
        const responseLines = completeLines.slice(start, i + 1);
        const consumed = completeLines.slice(0, i + 1).join("\r\n").length + 2;
        buffer = buffer.slice(consumed);
        return {
          code: Number(code),
          message: responseLines.join("\n"),
          lines: responseLines,
        };
      }
    }
    return null;
  }

  function flush() {
    while (waiters.length) {
      const response = parseResponse();
      if (!response) return;
      waiters.shift().resolve(response);
    }
  }

  function onData(chunk) {
    buffer += chunk.toString("utf8");
    flush();
  }

  function onError(error) {
    while (waiters.length) {
      waiters.shift().reject(error);
    }
  }

  function onClose() {
    while (waiters.length) {
      waiters.shift().reject(new Error("Koneksi SMTP ditutup server."));
    }
  }

  socket.on("data", onData);
  socket.on("error", onError);
  socket.on("close", onClose);

  return {
    read(timeoutMs = 20000) {
      const ready = parseResponse();
      if (ready) return Promise.resolve(ready);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const index = waiters.findIndex((waiter) => waiter.resolve === resolve);
          if (index >= 0) waiters.splice(index, 1);
          reject(new Error("Timeout menunggu respons SMTP."));
        }, timeoutMs);
        waiters.push({
          resolve: (value) => {
            clearTimeout(timer);
            resolve(value);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          },
        });
      });
    },
    dispose() {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    },
  };
}

function connectSocket(account) {
  const host = account.host;
  const port = Number(account.port || 587);
  const secure = Boolean(account.secure) || port === 465;
  const timeoutMs = Number(account.timeoutMs || 20000);

  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({
          host,
          port,
          servername: host,
          rejectUnauthorized: account.rejectUnauthorized !== false,
        })
      : net.connect({ host, port });

    const timer = setTimeout(() => {
      socket.destroy(new Error("Timeout koneksi SMTP."));
    }, timeoutMs);

    socket.once(secure ? "secureConnect" : "connect", () => {
      clearTimeout(timer);
      socket.setTimeout(timeoutMs);
      resolve(socket);
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.once("timeout", () => {
      socket.destroy(new Error("Timeout koneksi SMTP."));
    });
  });
}

function upgradeToTls(socket, account) {
  return new Promise((resolve, reject) => {
    const tlsSocket = tls.connect({
      socket,
      servername: account.host,
      rejectUnauthorized: account.rejectUnauthorized !== false,
    });
    tlsSocket.once("secureConnect", () => resolve(tlsSocket));
    tlsSocket.once("error", reject);
  });
}

function expect(response, expectedCodes, commandName) {
  if (!expectedCodes.includes(response.code)) {
    throw new Error(`${commandName || "SMTP"} gagal: ${response.message}`);
  }
  return response;
}

function writeCommand(socket, command) {
  socket.write(`${command}\r\n`);
}

async function command(socket, reader, text, expectedCodes, name = text) {
  writeCommand(socket, text);
  return expect(await reader.read(), expectedCodes, name);
}

function extractCaps(response) {
  return response.lines
    .map((line) => line.replace(/^\d{3}[ -]/, "").trim().toUpperCase())
    .filter(Boolean);
}

function encodeHeader(value) {
  const str = String(value || "");
  if (/^[\x20-\x7e]*$/.test(str)) return str.replace(/[\r\n]/g, " ");
  return `=?UTF-8?B?${Buffer.from(str).toString("base64")}?=`;
}

function formatAddress(name, email) {
  const safeEmail = String(email || "").replace(/[<>\r\n]/g, "");
  const safeName = encodeHeader(name || safeEmail);
  return safeName && safeName !== safeEmail ? `${safeName} <${safeEmail}>` : `<${safeEmail}>`;
}

function dotStuff(message) {
  return String(message).replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
}

function buildMime(mail) {
  const boundary = `----=_Part_${crypto.randomBytes(12).toString("hex")}`;
  const domain = String(mail.fromEmail || "").split("@")[1] || "localhost";
  const messageId = mail.messageId || `<${Date.now()}.${crypto.randomBytes(8).toString("hex")}@${domain}>`;
  const headers = [
    `From: ${formatAddress(mail.fromName, mail.fromEmail)}`,
    `To: ${formatAddress(mail.toName || "", mail.to)}`,
    `Subject: ${encodeHeader(mail.subject)}`,
    "MIME-Version: 1.0",
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    mail.replyTo ? `Reply-To: ${formatAddress("", mail.replyTo)}` : "",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ].filter(Boolean);

  const raw = `${headers.join("\r\n")}\r\n\r\n` +
    `--${boundary}\r\n` +
    "Content-Type: text/plain; charset=utf-8\r\n" +
    "Content-Transfer-Encoding: 8bit\r\n\r\n" +
    `${mail.text || ""}\r\n\r\n` +
    `--${boundary}\r\n` +
    "Content-Type: text/html; charset=utf-8\r\n" +
    "Content-Transfer-Encoding: 8bit\r\n\r\n" +
    `${mail.html || ""}\r\n\r\n` +
    `--${boundary}--`;
  return { raw, messageId };
}

async function openSession(account) {
  let socket = await connectSocket(account);
  let reader = createReader(socket);
  expect(await reader.read(), [220], "Greeting SMTP");

  let ehlo = await command(socket, reader, "EHLO localhost", [250], "EHLO");
  const caps = extractCaps(ehlo);
  const wantsStartTls = account.startTls !== false && !account.secure && Number(account.port || 587) !== 465;

  if (wantsStartTls && caps.some((cap) => cap.startsWith("STARTTLS"))) {
    await command(socket, reader, "STARTTLS", [220], "STARTTLS");
    reader.dispose();
    socket = await upgradeToTls(socket, account);
    reader = createReader(socket);
    ehlo = await command(socket, reader, "EHLO localhost", [250], "EHLO");
  }

  if (account.username && account.password) {
    await command(socket, reader, "AUTH LOGIN", [334], "AUTH LOGIN");
    await command(socket, reader, Buffer.from(account.username).toString("base64"), [334], "Username SMTP");
    await command(socket, reader, Buffer.from(account.password).toString("base64"), [235], "Password SMTP");
  }

  return { socket, reader };
}

async function closeSession(socket, reader) {
  try {
    await command(socket, reader, "QUIT", [221, 250], "QUIT");
  } catch (error) {
    // The connection can already be closed after a successful DATA command on some servers.
  } finally {
    reader.dispose();
    socket.end();
  }
}

async function verifyAccount(account) {
  const { socket, reader } = await openSession(account);
  await closeSession(socket, reader);
}

async function sendMail(account, mail) {
  const { socket, reader } = await openSession(account);
  const mime = buildMime(mail);
  try {
    await command(socket, reader, `MAIL FROM:<${mail.fromEmail}>`, [250], "MAIL FROM");
    await command(socket, reader, `RCPT TO:<${mail.to}>`, [250, 251], "RCPT TO");
    await command(socket, reader, "DATA", [354], "DATA");
    socket.write(`${dotStuff(mime.raw)}\r\n.\r\n`);
    expect(await reader.read(30000), [250], "Kirim email");
    return { messageId: mime.messageId };
  } finally {
    await closeSession(socket, reader);
  }
}

module.exports = {
  sendMail,
  verifyAccount,
};
