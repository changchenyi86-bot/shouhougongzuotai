import type { Staff } from "./api";

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, "");

/** q 的字母按顺序出现在 word 里、且首字母相同：tyj 能找到 tangyijie */
function initials(q: string, word: string): boolean {
  if (!word || q[0] !== word[0]) return false;
  let i = 0;
  for (const ch of word) if (ch === q[i] && ++i === q.length) return true;
  return false;
}

/** 转给同事时搜人：名字、组名包含输入；输入是字母时也按账号/邮箱前缀（多是拼音）找，支持拼音首字母 */
export function matchStaff(s: Staff, raw: string): boolean {
  const q = norm(raw);
  if (!q) return true;
  if ([s.name, s.team?.name ?? ""].some((t) => norm(t).includes(q))) return true;
  if (!/^[a-z0-9._-]+$/.test(q)) return false;
  const logins = [s.username, s.email?.split("@")[0] ?? "", s.sso_subject ?? ""].map(norm).filter(Boolean);
  return logins.some((l) => l.includes(q) || initials(q, l));
}
