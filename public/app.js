const $ = (selector) => document.querySelector(selector);

const defaults = {
  campaign: {
    subject: "Undangan Fasilitasi Pembuatan QRIS",
    senderName: "PANPEL CFD PKL 2026",
    themeColor: "#2563eb",
    smtpAccountId: "system",
    emailTemplate: "invitation",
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

let state = structuredClone(defaults);
let selectedRecipient = 0;
let saveTimer = null;
let inboxFilter = "all";
let inboxEmails = [];
let selectedInboxId = null;

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function normalizeColor(value) {
  const raw = String(value || "").trim();
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw.toLowerCase();
  if (/^[0-9a-f]{6}$/i.test(raw)) return `#${raw.toLowerCase()}`;
  return "#2563eb";
}

function getEmailIssue(email) {
  const value = String(email || "").trim();
  const commonDomainFixes = {
    "gmail.con": "gmail.com",
    "gmail.cmo": "gmail.com",
    "gmail.comm": "gmail.com",
    "gamil.com": "gmail.com",
    "gmial.com": "gmail.com",
    "yahoo.con": "yahoo.com",
    "hotmail.con": "hotmail.com",
    "outlook.con": "outlook.com",
  };

  if (!value) return "";
  if (/\s/.test(value)) return "Email mengandung spasi.";
  if (/[;,]/.test(value)) return "Email tidak boleh memakai koma atau titik koma.";
  if (value.endsWith(".")) return "Email tidak boleh diakhiri titik.";
  if (value.includes("..")) return "Email memiliki titik ganda.";
  if ((value.match(/@/g) || []).length !== 1) return "Email harus memiliki satu tanda @.";

  const [local, domainRaw] = value.split("@");
  const domain = String(domainRaw || "").toLowerCase();
  if (!local) return "Nama email sebelum @ belum diisi.";
  if (!domain) return "Domain email setelah @ belum diisi.";
  if (!/^[a-z0-9._%+-]+$/i.test(local)) return "Nama email berisi karakter tidak valid.";
  if (!/^[a-z0-9.-]+$/i.test(domain)) return "Domain email berisi karakter tidak valid.";
  if (commonDomainFixes[domain]) return `Kemungkinan typo, gunakan ${commonDomainFixes[domain]}.`;
  if (domain.endsWith(".con")) return "Kemungkinan typo .con, gunakan .com.";

  const labels = domain.split(".");
  if (labels.length < 2) return "Domain email belum memiliki ekstensi, contoh .com.";
  if (labels.some((label) => !label || label.startsWith("-") || label.endsWith("-"))) {
    return "Domain email memiliki titik atau tanda hubung yang salah.";
  }

  const tld = labels.at(-1);
  if (!/^[a-z]{2,24}$/i.test(tld)) return "Ekstensi domain email tidak valid.";
  if (domain === "gmail.co" || domain === "gmail.co.id") return "Domain Gmail biasanya gmail.com.";
  return "";
}

function recipientData(recipient) {
  return {
    name: recipient?.name || "",
    email: recipient?.email || "",
    codeId: recipient?.codeId || "",
    category: recipient?.category || "",
    address: recipient?.address || "",
    linkDrive: recipient?.linkDrive || "",
  };
}

function personalize(text, recipient) {
  const data = recipientData(recipient);
  const replacements = {
    NAMA: data.name,
    EMAIL: data.email,
    KODEID: data.codeId,
    KODE_ID: data.codeId,
    KATEGORI: data.category,
    ALAMAT: data.address,
    LINKDRIVE: data.linkDrive,
    LINK_DRIVE: data.linkDrive,
  };

  return String(text || "").replace(/\{\{?\s*([A-Z_]+)\s*\}?\}/gi, (match, key) => {
    const value = replacements[String(key).toUpperCase()];
    return value === undefined ? match : value;
  });
}

function linesToHtml(text) {
  return escapeHtml(text)
    .split(/\r?\n/)
    .map((line) => (line.trim() ? line : "&nbsp;"))
    .join("<br>");
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveConfig, 350);
}

async function saveConfig() {
  try {
    await fetch("/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(state),
    });
  } catch (error) {
    setStatus(`Gagal simpan otomatis: ${error.message}`);
  }
}

function setStatus(message) {
  $("#statusLog").textContent = message;
}

function logTime() {
  return new Date().toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function clearSendLog() {
  $("#sendLog").innerHTML = '<li class="muted">Belum ada aktivitas pengiriman.</li>';
}

function appendSendLog(type, message) {
  const log = $("#sendLog");
  const muted = log.querySelector(".muted");
  if (muted) muted.remove();

  const item = document.createElement("li");
  item.className = type;
  item.innerHTML = `<time>${escapeHtml(logTime())}</time><span>${escapeHtml(message)}</span>`;
  log.appendChild(item);
  log.scrollTop = log.scrollHeight;
}

function setSendingState(isSending) {
  ["sendCampaign", "sendTest", "verifySmtp", "uploadData", "addRecipient"].forEach((id) => {
    const element = $(`#${id}`);
    if (element) element.disabled = isSending;
  });
}

function setTheme(color) {
  const normalized = normalizeColor(color);
  state.campaign.themeColor = normalized;
  document.documentElement.style.setProperty("--theme", normalized);
  $("#themeColor").value = normalized;
  $("#themePicker").value = normalized;
}

function readCampaignInputs() {
  state.campaign.subject = $("#subject").value;
  state.campaign.senderName = $("#senderName").value;
  state.campaign.customMessage = $("#customMessage").value;
  state.campaign.smtpAccountId = $("#smtpAccount").value;
  state.campaign.emailTemplate = $("#emailTemplate").value;
  setTheme($("#themeColor").value);
}

function renderSmtpOptions() {
  const selected = state.campaign.smtpAccountId;
  $("#smtpAccount").innerHTML = state.smtpAccounts
    .map((account) => `<option value="${escapeHtml(account.id)}">${escapeHtml(account.label || account.fromEmail || "Akun SMTP")}</option>`)
    .join("");
  const exists = state.smtpAccounts.some((account) => account.id === selected);
  $("#smtpAccount").value = exists ? selected : state.smtpAccounts[0]?.id || "";
  state.campaign.smtpAccountId = $("#smtpAccount").value;
}

function renderRecipients() {
  const container = $("#recipients");
  $("#recipientCount").textContent = `${state.recipients.length} Penerima`;

  container.innerHTML = state.recipients
    .map((recipient, index) => {
      const data = recipientData(recipient);
      const emailIssue = getEmailIssue(data.email);
      const cardClass = [
        "recipient-card",
        index === selectedRecipient ? "is-selected" : "",
        emailIssue ? "has-email-error" : "",
      ].join(" ");
      return `
        <article class="${cardClass}" data-index="${index}">
          <div class="recipient-fields">
            ${recipientInput(index, "name", "Nama", data.name, "", "user")}
            ${recipientInput(index, "email", "Email", data.email, emailIssue, "mail")}
            ${recipientInput(index, "codeId", "Kode ID", data.codeId, "", "hash")}
            ${recipientInput(index, "category", "Kategori", data.category, "", "tag")}
            ${recipientInput(index, "address", "Alamat", data.address, "", "map-pin")}
            ${recipientInput(index, "linkDrive", "Link Drive", data.linkDrive, "", "link")}
          </div>
          <div class="recipient-actions">
            <button class="icon-btn-action" type="button" data-action="preview" title="Preview penerima"><i data-lucide="eye"></i></button>
            <button class="icon-btn-action remove" type="button" data-action="remove" title="Hapus penerima"><i data-lucide="trash-2"></i></button>
          </div>
        </article>`;
    })
    .join("");

  container.querySelectorAll("input").forEach((input) => {
    input.addEventListener("input", () => {
      const index = Number(input.dataset.index);
      state.recipients[index][input.dataset.key] = input.value;
      if (input.dataset.key === "email") updateEmailInputState(input);
      if (selectedRecipient === index) renderPreview();
      scheduleSave();
    });
  });

  container.querySelectorAll("button").forEach((button) => {
    button.addEventListener("click", () => {
      const card = button.closest(".recipient-card");
      const index = Number(card.dataset.index);
      if (button.dataset.action === "preview") {
        selectedRecipient = index;
      }
      if (button.dataset.action === "remove") {
        if (state.recipients.length === 1) {
          state.recipients[0] = emptyRecipient();
          selectedRecipient = 0;
        } else {
          state.recipients.splice(index, 1);
          selectedRecipient = Math.max(0, Math.min(selectedRecipient, state.recipients.length - 1));
        }
      }
      renderRecipients();
      renderPreview();
      scheduleSave();
    });
  });
  
  if (window.lucide) lucide.createIcons();
}

function recipientInput(index, key, label, value, issue = "", icon = "") {
  return `
    <label class="field">
      <span class="field-label"><i data-lucide="${icon}"></i> ${escapeHtml(label)}</span>
      <input class="${issue ? "invalid-email" : ""}" data-index="${index}" data-key="${key}" value="${escapeHtml(value)}" autocomplete="off" placeholder="Masukkan ${escapeHtml(label)}...">
      ${issue ? `<small class="email-warning">${escapeHtml(issue)}</small>` : ""}
    </label>`;
}

function emptyRecipient() {
  const number = String(state.recipients.length + 1).padStart(3, "0");
  return {
    name: "",
    email: "",
    codeId: `PKL-${number}`,
    category: "",
    address: "",
    linkDrive: "",
  };
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      resolve(result.includes(",") ? result.split(",").pop() : result);
    };
    reader.onerror = () => reject(reader.error || new Error("Gagal membaca file."));
    reader.readAsDataURL(file);
  });
}

function renderImportPreview(recipients) {
  const container = $("#importPreview");
  if (!recipients.length) {
    container.hidden = true;
    container.innerHTML = "";
    return;
  }

  const rows = recipients
    .map((recipient, index) => {
      const data = recipientData(recipient);
      const issue = getEmailIssue(data.email);
      return `
        <tr class="${issue ? "has-error" : ""}">
          <td>${index + 1}</td>
          <td>${escapeHtml(data.name)}</td>
          <td>${escapeHtml(data.email)}</td>
          <td>${escapeHtml(data.codeId)}</td>
          <td>${escapeHtml(data.category)}</td>
          <td>${escapeHtml(data.address)}</td>
          <td>${escapeHtml(data.linkDrive)}</td>
          <td class="${issue ? "error-text" : ""}">${escapeHtml(issue || "OK")}</td>
        </tr>`;
    })
    .join("");

  container.hidden = false;
  container.innerHTML = `
    <table>
      <caption>Data hasil upload (${recipients.length} baris)</caption>
      <thead>
        <tr>
          <th>No</th>
          <th>Nama</th>
          <th>Email</th>
          <th>Kode ID</th>
          <th>Kategori</th>
          <th>Alamat</th>
          <th>Link Drive</th>
          <th>Status Email</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function updateEmailInputState(input) {
  const issue = getEmailIssue(input.value);
  input.classList.toggle("invalid-email", Boolean(issue));
  input.closest(".recipient-card")?.classList.toggle("has-email-error", Boolean(issue));

  const field = input.closest(".field");
  const existing = field?.querySelector(".email-warning");
  if (!field) return;
  if (issue && existing) {
    existing.textContent = issue;
  } else if (issue) {
    field.insertAdjacentHTML("beforeend", `<small class="email-warning">${escapeHtml(issue)}</small>`);
  } else {
    existing?.remove();
  }
}

function renderSmtpEditor() {
  const container = $("#smtpEditor");
  container.innerHTML = state.smtpAccounts
    .map((account, index) => `
      <article class="smtp-card" data-index="${index}">
        <div class="smtp-card-head">
          <strong><i data-lucide="server"></i> ${escapeHtml(account.label || "Akun SMTP")}</strong>
          <button class="btn btn-ghost btn-sm" type="button" data-action="remove-smtp"><i data-lucide="trash-2"></i> Hapus</button>
        </div>
        <div class="smtp-grid">
          ${smtpInput(index, "label", "Nama Akun", account.label)}
          ${smtpInput(index, "fromEmail", "Email Pengirim", account.fromEmail)}
          ${smtpInput(index, "host", "Host SMTP", account.host)}
          ${smtpInput(index, "port", "Port", account.port || 587, "number")}
          ${smtpInput(index, "username", "Username", account.username)}
          ${smtpInput(index, "password", "Password", account.password, "password")}
          ${smtpInput(index, "replyTo", "Reply-To", account.replyTo)}
          <label class="switch">
            <input data-index="${index}" data-key="secure" type="checkbox" ${account.secure ? "checked" : ""}>
            <span>SSL Langsung</span>
          </label>
          <label class="switch">
            <input data-index="${index}" data-key="startTls" type="checkbox" ${account.startTls !== false ? "checked" : ""}>
            <span>STARTTLS</span>
          </label>
        </div>
      </article>`)
    .join("");

  container.querySelectorAll("input").forEach((input) => {
    input.addEventListener("input", () => {
      const index = Number(input.dataset.index);
      const key = input.dataset.key;
      state.smtpAccounts[index][key] = input.type === "checkbox" ? input.checked : input.value;
      if (key === "label" || key === "fromEmail") renderSmtpOptions();
      scheduleSave();
    });
  });

  container.querySelectorAll("[data-action='remove-smtp']").forEach((button) => {
    button.addEventListener("click", () => {
      const index = Number(button.closest(".smtp-card").dataset.index);
      if (state.smtpAccounts.length === 1) {
        setStatus("Minimal harus ada 1 akun SMTP.");
        return;
      }
      const removed = state.smtpAccounts.splice(index, 1)[0];
      if (removed.id === state.campaign.smtpAccountId) {
        state.campaign.smtpAccountId = state.smtpAccounts[0].id;
      }
      renderSmtpOptions();
      renderSmtpEditor();
      scheduleSave();
    });
  });
  
  if (window.lucide) lucide.createIcons();
}

function smtpInput(index, key, label, value, type = "text") {
  return `
    <label class="field">
      <span class="field-label">${escapeHtml(label)}</span>
      <input data-index="${index}" data-key="${key}" type="${type}" value="${escapeHtml(value ?? "")}" autocomplete="off" placeholder="${escapeHtml(label)}...">
    </label>`;
}

function renderPreview() {
  readCampaignInputs();
  const recipient = recipientData(state.recipients[selectedRecipient] || state.recipients[0] || {});
  $("#previewData").textContent = `Data: ${recipient.name || "-"}`;
  $("#testEmail").value ||= recipient.email;

  const message = linesToHtml(personalize(state.campaign.customMessage, recipient));
  const template = state.campaign.emailTemplate || "invitation";

  if (template === "full") {
    const rows = [
      ["Nama Penerima", recipient.name],
      ["KODE-ID", recipient.codeId],
      ["Jenis Dagangan", recipient.category],
      ["Alamat", recipient.address],
      ["Email", recipient.email],
      ["Link Drive", recipient.linkDrive],
    ]
      .filter(([, value]) => value)
      .map(([label, value]) => {
        const isLink = /^https?:\/\//i.test(value);
        const content = isLink ? `<a href="${escapeHtml(value)}" target="_blank" rel="noreferrer">${escapeHtml(value)}</a>` : escapeHtml(value);
        return `<tr><td>${escapeHtml(label)}</td><td class="${label === "KODE-ID" ? "code" : ""}">${content}</td></tr>`;
      })
      .join("");

    $("#emailPreview").innerHTML = `
      <p>Halo <strong>${escapeHtml(recipient.name || "Bapak/Ibu")}</strong>,</p>
      <div>${message}</div>
      <table>${rows}</table>
      <p style="margin-top:1.5rem; padding-top:1rem; border-top:1px solid #e2e8f0; font-size:0.75rem; color:#64748b;">Email ini dikirim oleh ${escapeHtml(state.campaign.senderName || "Notifikasi Sistem")}.</p>`;
  } else {
    $("#emailPreview").innerHTML = `
      <p>Halo <strong>${escapeHtml(recipient.name || "Bapak/Ibu")}</strong>,</p>
      <div>${message}</div>
      <p style="margin-top:1.5rem; padding-top:1rem; border-top:1px solid #e2e8f0; font-size:0.75rem; color:#64748b;">Email ini dikirim oleh ${escapeHtml(state.campaign.senderName || "Notifikasi Sistem")}.</p>`;
  }
}

function collectPayload(overrideRecipient) {
  readCampaignInputs();
  return {
    config: state,
    campaign: state.campaign,
    recipients: state.recipients,
    recipient: overrideRecipient,
  };
}

async function sendOneRecipient(recipient) {
  try {
    return await postJson("/api/campaign/send-one", collectPayload(recipient));
  } catch (error) {
    if (/endpoint tidak ditemukan|http 404/i.test(error.message)) {
      return postJson("/api/smtp/test", collectPayload(recipient));
    }
    throw error;
  }
}

async function postJson(url, payload) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || "Request gagal.");
  }
  return data;
}

async function getJson(url) {
  const response = await fetch(url);
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || "Request gagal.");
  }
  return data;
}

function formatDateTime(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleString("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function inboxPreview(email) {
  return String(email.body_text || email.body_html || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

function setInboxStatus(message) {
  $("#inboxStatus").textContent = message;
}

function setView(view) {
  const isInbox = view === "inbox";
  $("#campaignView").hidden = isInbox;
  $("#inboxView").hidden = !isInbox;
  $("#showCampaignView").classList.toggle("is-active", !isInbox);
  $("#showInboxView").classList.toggle("is-active", isInbox);
  if (isInbox) loadInbox();
}

async function loadInbox() {
  try {
    setInboxStatus("Memuat inbox...");
    const result = await getJson(`/api/emails/inbox?filter=${encodeURIComponent(inboxFilter)}`);
    inboxEmails = result.emails || [];
    const allResult = inboxFilter === "all" ? result : await getJson("/api/emails/inbox?filter=all");
    const unreadCount = (allResult.emails || []).filter((email) => !email.is_read).length;
    $("#unreadBadge").textContent = unreadCount;

    if (!inboxEmails.some((email) => email.id === selectedInboxId)) {
      selectedInboxId = inboxEmails[0]?.id || null;
    }

    renderInboxList();
    renderInboxDetail();
    setInboxStatus(`${inboxEmails.length} email ditampilkan.`);
  } catch (error) {
    inboxEmails = [];
    selectedInboxId = null;
    renderInboxList();
    renderInboxDetail();
    setInboxStatus(`Inbox gagal dimuat: ${error.message}`);
  }
}

function renderInboxList() {
  const container = $("#inboxList");
  if (!inboxEmails.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon"><i data-lucide="inbox"></i></div>
        <span>Belum ada email masuk untuk filter ini.</span>
      </div>`;
    if (window.lucide) lucide.createIcons();
    return;
  }

  container.innerHTML = inboxEmails
    .map((email) => `
      <button class="inbox-item ${email.is_read ? "" : "is-unread"} ${email.id === selectedInboxId ? "is-active" : ""}" type="button" data-inbox-id="${email.id}">
        <span class="inbox-item-head">
          <span class="inbox-sender">
            <strong>${escapeHtml(email.from_name || email.from_email || "Tanpa nama")}</strong>
            <small>${escapeHtml(email.from_email || "-")}</small>
          </span>
          <span class="read-badge ${email.is_read ? "read" : "unread"}">${email.is_read ? "Read" : "Unread"}</span>
        </span>
        <span class="inbox-subject">${escapeHtml(email.subject || "(Tanpa subject)")}</span>
        <span class="inbox-preview">${escapeHtml(inboxPreview(email) || "Tidak ada isi preview.")}</span>
        <span class="inbox-item-head" style="margin-top: 0.25rem;">
          <span class="inbox-date">${escapeHtml(formatDateTime(email.received_at))}</span>
          ${email.is_related ? '<span class="related-badge">Terkait</span>' : ""}
        </span>
      </button>`)
    .join("");

  container.querySelectorAll("[data-inbox-id]").forEach((button) => {
    button.addEventListener("click", () => {
      selectedInboxId = Number(button.dataset.inboxId);
      renderInboxList();
      renderInboxDetail();
    });
  });
  
  if (window.lucide) lucide.createIcons();
}

function renderInboxDetail() {
  const container = $("#inboxDetail");
  const email = inboxEmails.find((item) => item.id === selectedInboxId);
  if (!email) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon"><i data-lucide="mail-open"></i></div>
        <span>Pilih email dari daftar untuk melihat detail.</span>
      </div>`;
    if (window.lucide) lucide.createIcons();
    return;
  }

  container.innerHTML = `
    <div class="detail-head">
      <div>
        <h2>${escapeHtml(email.subject || "(Tanpa subject)")}</h2>
      </div>
      <div class="detail-meta">
        <span><strong>Dari:</strong> ${escapeHtml(email.from_name || "-")} &lt;${escapeHtml(email.from_email || "-")}&gt;</span>
        <span><strong>Ke:</strong> ${escapeHtml(email.to_email || "-")}</span>
        <span><strong>Tanggal:</strong> ${escapeHtml(formatDateTime(email.received_at))}</span>
        <span><strong>Message-ID:</strong> ${escapeHtml(email.message_id || "-")}</span>
      </div>
      <div class="detail-actions">
        <span class="read-badge ${email.is_read ? "read" : "unread"}">${email.is_read ? "Sudah dibaca" : "Belum dibaca"}</span>
        ${email.is_related ? '<span class="related-badge">Balasan kampanye</span>' : ""}
        <button id="markInboxRead" class="btn btn-outline btn-sm" type="button" ${email.is_read ? "disabled" : ""}>
          <i data-lucide="check-circle"></i> Mark as read
        </button>
      </div>
    </div>
    <div class="detail-body">${escapeHtml(email.body_text || inboxPreview(email) || "Email ini tidak memiliki isi teks.")}</div>`;

  $("#markInboxRead")?.addEventListener("click", async () => {
    try {
      setInboxStatus("Menandai email sebagai sudah dibaca...");
      await postJson(`/api/emails/inbox/${email.id}/read`, {});
      await loadInbox();
      setInboxStatus("Email ditandai sudah dibaca.");
    } catch (error) {
      setInboxStatus(`Gagal mark as read: ${error.message}`);
    }
  });
  
  if (window.lucide) lucide.createIcons();
}

async function syncInboxNow() {
  try {
    $("#syncInbox").disabled = true;
    setInboxStatus("Sync IMAP berjalan...");
    const result = await postJson("/api/emails/sync", { limit: 50 });
    await loadInbox();
    setInboxStatus(`Sync selesai. Scan ${result.scanned || 0}, baru ${result.inserted || 0}, update ${result.updated || 0}.`);
  } catch (error) {
    setInboxStatus(`Sync gagal: ${error.message}`);
  } finally {
    $("#syncInbox").disabled = false;
  }
}

async function loadConfig() {
  try {
    const response = await fetch("/api/config");
    if (!response.ok) throw new Error("Gagal membaca konfigurasi.");
    const config = await response.json();
    state = {
      campaign: { ...defaults.campaign, ...(config.campaign || {}) },
      recipients: Array.isArray(config.recipients) && config.recipients.length ? config.recipients : structuredClone(defaults.recipients),
      smtpAccounts: Array.isArray(config.smtpAccounts) && config.smtpAccounts.length ? config.smtpAccounts : structuredClone(defaults.smtpAccounts),
    };
  } catch (error) {
    setStatus(`Memakai konfigurasi bawaan: ${error.message}`);
  }
}

function bindStaticEvents() {
  $("#showCampaignView").addEventListener("click", () => setView("campaign"));
  $("#showInboxView").addEventListener("click", () => setView("inbox"));
  $("#syncInbox").addEventListener("click", syncInboxNow);

  document.querySelectorAll("[data-inbox-filter]").forEach((button) => {
    button.addEventListener("click", () => {
      inboxFilter = button.dataset.inboxFilter;
      document.querySelectorAll("[data-inbox-filter]").forEach((item) => {
        item.classList.toggle("is-active", item === button);
      });
      selectedInboxId = null;
      loadInbox();
    });
  });

  ["subject", "senderName", "customMessage", "smtpAccount", "emailTemplate"].forEach((id) => {
    $(`#${id}`).addEventListener("input", () => {
      renderPreview();
      scheduleSave();
    });
    $(`#${id}`).addEventListener("change", () => {
      renderPreview();
      scheduleSave();
    });
  });

  $("#themeColor").addEventListener("input", () => {
    setTheme($("#themeColor").value);
    renderPreview();
    scheduleSave();
  });

  $("#themePicker").addEventListener("input", () => {
    setTheme($("#themePicker").value);
    renderPreview();
    scheduleSave();
  });

  $("#addRecipient").addEventListener("click", () => {
    state.recipients.push(emptyRecipient());
    selectedRecipient = state.recipients.length - 1;
    renderRecipients();
    renderPreview();
    scheduleSave();
  });

  $("#clearAllRecipients").addEventListener("click", () => {
    if (!state.recipients.length) return;
    const confirmed = window.confirm(`Hapus semua ${state.recipients.length} penerima? Data tidak bisa dikembalikan.`);
    if (!confirmed) return;
    state.recipients = [emptyRecipient()];
    selectedRecipient = 0;
    renderImportPreview([]);
    renderRecipients();
    renderPreview();
    scheduleSave();
    setStatus("Semua data penerima telah dihapus.");
  });

  $("#uploadData").addEventListener("click", () => {
    $("#fileImport").click();
  });

  $("#fileImport").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      setStatus(`Membaca ${file.name}...`);
      const contentBase64 = await fileToBase64(file);
      const result = await postJson("/api/import/recipients", {
        fileName: file.name,
        contentBase64,
      });

      state.recipients = result.recipients.length ? result.recipients : [emptyRecipient()];
      selectedRecipient = 0;
      renderImportPreview(result.recipients);
      renderRecipients();
      renderPreview();
      scheduleSave();

      const invalidCount = result.recipients.filter((recipient) => getEmailIssue(recipient.email)).length;
      setStatus(`Upload selesai: ${result.imported} baris terbaca${invalidCount ? `, ${invalidCount} email perlu diperbaiki.` : "."}`);
    } catch (error) {
      setStatus(`Upload gagal: ${error.message}`);
    } finally {
      event.target.value = "";
    }
  });

  $("#clearLog").addEventListener("click", clearSendLog);

  $("#addSmtp").addEventListener("click", () => {
    const id = `smtp-${Date.now()}`;
    state.smtpAccounts.push({
      id,
      label: "Akun SMTP Baru",
      host: "",
      port: 587,
      secure: false,
      startTls: true,
      username: "",
      password: "",
      fromEmail: "",
      replyTo: "",
    });
    state.campaign.smtpAccountId = id;
    renderSmtpOptions();
    renderSmtpEditor();
    scheduleSave();
  });

  $("#verifySmtp").addEventListener("click", async () => {
    try {
      setStatus("Mengecek koneksi SMTP...");
      await saveConfig();
      const account = state.smtpAccounts.find((item) => item.id === state.campaign.smtpAccountId);
      const result = await postJson("/api/smtp/verify", { config: state, account });
      setStatus(result.message || "Koneksi SMTP berhasil.");
    } catch (error) {
      setStatus(`Koneksi gagal: ${error.message}`);
    }
  });

  $("#sendTest").addEventListener("click", async () => {
    try {
      const recipient = { ...state.recipients[selectedRecipient], email: $("#testEmail").value || state.recipients[selectedRecipient]?.email };
      const issue = getEmailIssue(recipient.email);
      if (issue) {
        setStatus(`Test email belum bisa dikirim: ${issue}`);
        return;
      }
      setStatus("Mengirim test email...");
      appendSendLog("pending", `Mengirim test ke ${recipient.email}`);
      await saveConfig();
      const result = await postJson("/api/smtp/test", collectPayload(recipient));
      setStatus(result.message || "Test email terkirim.");
      appendSendLog("success", result.message || `Test terkirim ke ${recipient.email}`);
    } catch (error) {
      setStatus(`Test email gagal: ${error.message}`);
      appendSendLog("error", `Test gagal: ${error.message}`);
    }
  });

  $("#sendCampaign").addEventListener("click", async () => {
    const recipientsToSend = state.recipients.filter((recipient) => recipient.name && recipient.email);
    const total = recipientsToSend.length;
    if (!total) {
      setStatus("Minimal 1 penerima dengan nama dan email wajib diisi.");
      return;
    }
    const invalidEmails = state.recipients
      .map((recipient, index) => ({ index: index + 1, email: recipient.email, issue: getEmailIssue(recipient.email) }))
      .filter((item) => item.email && item.issue);
    if (invalidEmails.length) {
      const sample = invalidEmails.slice(0, 3).map((item) => `baris ${item.index}: ${item.email} (${item.issue})`).join("; ");
      setStatus(`Perbaiki email merah dulu sebelum blast. ${sample}`);
      return;
    }
    const approved = window.confirm(`Kirim email blast ke ${total} penerima? Pastikan test email sudah sesuai.`);
    if (!approved) return;

    let sent = 0;
    let failed = 0;
    setSendingState(true);
    clearSendLog();
    appendSendLog("pending", `Mulai blast ke ${total} penerima.`);

    try {
      setStatus(`Mengirim blast ke ${total} penerima...`);
      await saveConfig();

      for (const [index, recipient] of recipientsToSend.entries()) {
        const label = `${recipient.name} <${recipient.email}>`;
        appendSendLog("pending", `(${index + 1}/${total}) Mengirim ke ${label}`);

        try {
          await sendOneRecipient(recipient);
          sent += 1;
          appendSendLog("success", `Berhasil terkirim ke ${label}`);
        } catch (error) {
          failed += 1;
          appendSendLog("error", `Gagal ke ${label}: ${error.message}`);
        }

        setStatus(`Berjalan... terkirim ${sent}, gagal ${failed}, total ${total}.`);
      }

      appendSendLog(failed ? "error" : "success", `Selesai. Terkirim ${sent}, gagal ${failed}.`);
      setStatus(`Selesai. Terkirim: ${sent}, gagal: ${failed}.`);
    } finally {
      setSendingState(false);
    }
  });
}

function hydrateInputs() {
  $("#subject").value = state.campaign.subject;
  $("#senderName").value = state.campaign.senderName;
  $("#customMessage").value = state.campaign.customMessage;
  $("#emailTemplate").value = state.campaign.emailTemplate || "invitation";
  setTheme(state.campaign.themeColor);
  renderSmtpOptions();
  renderRecipients();
  renderSmtpEditor();
  renderPreview();
}

async function init() {
  bindStaticEvents();
  await loadConfig();
  hydrateInputs();
  loadInbox();
}

init();
