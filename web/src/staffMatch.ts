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
  return matchPerson(s.name, s.team?.name ?? "", [s.username, s.email?.split("@")[0] ?? "", s.sso_subject ?? ""], raw);
}

/** 同上，给只有名字、组名和账号的人用（比如旧系统的同事） */
export function matchPerson(name: string, group: string, logins: string[], raw: string): boolean {
  const q = norm(raw);
  if (!q) return true;
  if ([name, group].some((t) => norm(t).includes(q))) return true;
  if (!/^[a-z0-9._-]+$/.test(q)) return false;
  return logins.map(norm).filter(Boolean).some((l) => l.includes(q) || initials(q, l));
}
