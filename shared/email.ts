/** Åpne e-posttjenester. Ingen organisasjon kan gi tilgang til alle som har en adresse der. */
export const OPEN_MAIL = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "outlook.no", "hotmail.com", "hotmail.no", "hotmail.se", "hotmail.co.uk", "live.com", "live.no", "live.se",
  "msn.com", "yahoo.com", "yahoo.no", "ymail.com", "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com",
  "gmx.net", "mail.com", "zoho.com", "yandex.com", "mail.ru", "tutanota.com", "fastmail.com", "hey.com", "online.no", "start.no", "frisurf.no",
  "broadpark.no", "getmail.no", "c2i.net", "lyse.net", "altibox.no", "tele2.no", "chello.no", "netcom.no", "bluewin.ch", "web.de",
]);

/** Er adressen på en åpen e-posttjeneste (gmail, hotmail, online.no …)? */
export function isOpenMail(email: string): boolean {
  const at = email.trim().toLowerCase().split("@")[1];
  return Boolean(at && OPEN_MAIL.has(at));
}

/** Ligger adressen på et av domenene (eller et underdomene)? */
export function onDomain(email: string, domains: readonly string[]): boolean {
  const at = email.trim().toLowerCase().split("@")[1];
  return Boolean(at && domains.some((d) => at === d || at.endsWith(`.${d}`)));
}
