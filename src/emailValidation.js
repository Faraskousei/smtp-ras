const commonDomainFixes = new Map([
  ["gmail.con", "gmail.com"],
  ["gmail.cmo", "gmail.com"],
  ["gmail.comm", "gmail.com"],
  ["gamil.com", "gmail.com"],
  ["gmial.com", "gmail.com"],
  ["yahoo.con", "yahoo.com"],
  ["hotmail.con", "hotmail.com"],
  ["outlook.con", "outlook.com"],
]);

function getEmailIssue(email) {
  const value = String(email || "").trim();
  if (!value) return "Email wajib diisi.";
  if (/\s/.test(value)) return "Email mengandung spasi.";
  if (/[;,]/.test(value)) return "Email tidak boleh memakai koma atau titik koma.";
  if (value.endsWith(".")) return "Email tidak boleh diakhiri titik.";
  if (value.includes("..")) return "Email memiliki titik ganda.";

  const atCount = (value.match(/@/g) || []).length;
  if (atCount !== 1) return "Email harus memiliki satu tanda @.";

  const [local, domainRaw] = value.split("@");
  const domain = String(domainRaw || "").toLowerCase();

  if (!local) return "Nama email sebelum @ belum diisi.";
  if (!domain) return "Domain email setelah @ belum diisi.";
  if (!/^[a-z0-9._%+-]+$/i.test(local)) return "Nama email berisi karakter tidak valid.";
  if (!/^[a-z0-9.-]+$/i.test(domain)) return "Domain email berisi karakter tidak valid.";

  const suggested = commonDomainFixes.get(domain);
  if (suggested) return `Kemungkinan typo, gunakan ${suggested}.`;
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

module.exports = {
  getEmailIssue,
};
