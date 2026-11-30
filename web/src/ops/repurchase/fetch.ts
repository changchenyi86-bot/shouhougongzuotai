/** 复购页沿用旧看板的取数写法；工作台后端出错时返回 {detail}，这里转成旧页面认的 {message} */
export async function opsFetch(input: string, init?: RequestInit): Promise<Response> {
  const r = await fetch(input, { credentials: "same-origin", ...init });
  if (r.ok) return r;
  const text = await r.text();
  let body: Record<string, unknown> = {};
  try {
    const v = JSON.parse(text);
    if (v && typeof v === "object" && !Array.isArray(v)) body = v;
  } catch {
    /* 非 JSON 的错误页 */
  }
  if (typeof body.message !== "string") {
    body.message = r.status === 401 ? "登录已失效，请刷新页面重新登录。" : r.status === 403 ? "只有管理员能看这一页。" : typeof body.detail === "string" ? body.detail : undefined;
  }
  return new Response(JSON.stringify(body), { status: r.status, headers: { "Content-Type": "application/json" } });
}
