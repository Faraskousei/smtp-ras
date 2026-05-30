function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function normalizeRecipient(recipient) {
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
  const data = normalizeRecipient(recipient);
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

function buildRows(recipient, themeColor) {
  const data = normalizeRecipient(recipient);
  const rows = [
    ["Nama Penerima", data.name],
    ["KODE-ID", data.codeId],
    ["Jenis Dagangan", data.category],
    ["Alamat", data.address],
    ["Email", data.email],
    ["Link Drive", data.linkDrive],
  ];

  return rows
    .filter(([, value]) => value)
    .map(([label, value]) => {
      const isLink = /^https?:\/\//i.test(value);
      const displayValue = isLink
        ? `<a href="${escapeHtml(value)}" style="color:${themeColor}; text-decoration:none; font-weight:700;">${escapeHtml(value)}</a>`
        : escapeHtml(value);
      const accent = label === "KODE-ID" ? `font-weight:800; color:${themeColor};` : "";
      return `
        <tr>
          <td style="width:36%; padding:14px 16px; border:1px solid #dfe5ef; background:#f8fafc; font-weight:800; color:#334155;">${escapeHtml(label)}</td>
          <td style="padding:14px 16px; border:1px solid #dfe5ef; color:#0f172a; ${accent}">${displayValue}</td>
        </tr>`;
    })
    .join("");
}

function buildEmailHtml({ campaign, recipient, themeColor }) {
  const color = themeColor || campaign?.themeColor || "#2563eb";
  const data = normalizeRecipient(recipient);
  const message = linesToHtml(personalize(campaign?.customMessage || "", data));
  const template = campaign?.emailTemplate || "invitation";

  const rowsHtml = template === "full" ? `
            <tr>
              <td style="padding:12px 34px 32px 34px;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse; border:1px solid #dfe5ef; overflow:hidden; font-size:14px;">
                  ${buildRows(data, color)}
                </table>
              </td>
            </tr>` : "";

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(personalize(campaign?.subject || "Notifikasi", data))}</title>
  </head>
  <body style="margin:0; padding:0; background:#eef3ff; font-family:Arial, Helvetica, sans-serif; color:#0f172a;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#eef3ff; padding:28px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:620px; background:#ffffff; border-collapse:separate; overflow:hidden; border-top:5px solid ${color}; box-shadow:0 16px 40px rgba(15,23,42,.08);">
            <tr>
              <td style="padding:32px 34px 20px 34px; font-size:16px; line-height:1.62;">
                <p style="margin:0 0 20px 0;">Halo <strong>${escapeHtml(data.name || "Bapak/Ibu")}</strong>,</p>
                <div>${message}</div>
              </td>
            </tr>${rowsHtml}
            <tr>
              <td style="padding:20px 34px 30px 34px; border-top:1px solid #e2e8f0; color:#64748b; font-size:12px; line-height:1.6;">
                Email ini dikirim oleh ${escapeHtml(campaign?.senderName || "Notifikasi Sistem")}.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function buildPlainText({ campaign, recipient }) {
  const data = normalizeRecipient(recipient);
  const message = personalize(campaign?.customMessage || "", data);
  const template = campaign?.emailTemplate || "invitation";

  const lines = [
    `Halo ${data.name || "Bapak/Ibu"},`,
    "",
    message,
  ];

  if (template === "full") {
    lines.push("");
    if (data.name) lines.push(`Nama Penerima: ${data.name}`);
    if (data.codeId) lines.push(`KODE-ID: ${data.codeId}`);
    if (data.category) lines.push(`Jenis Dagangan: ${data.category}`);
    if (data.address) lines.push(`Alamat: ${data.address}`);
    if (data.email) lines.push(`Email: ${data.email}`);
    if (data.linkDrive) lines.push(`Link Drive: ${data.linkDrive}`);
  }

  lines.push("", "---", `Email ini dikirim oleh ${campaign?.senderName || "Notifikasi Sistem"}.`);
  return lines.join("\n");
}

module.exports = {
  buildEmailHtml,
  buildPlainText,
  escapeHtml,
  personalize,
};
