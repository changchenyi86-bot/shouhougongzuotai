import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchDingTalkChats,
  fetchDingTalkLogin,
  fetchSendState,
  logoutDingTalk,
  startDingTalkLogin,
  syncDingTalkChat,
  type DingTalkChat,
  type DingTalkLogin,
  type DingTalkState,
} from "./api";

function when(iso: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  const time = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  return new Date().toDateString() === d.toDateString()
    ? time
    : `${d.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" })} ${time}`;
}

function AccountState({ s }: { s: DingTalkState | null | undefined }) {
  if (!s?.enabled) return <span className="st muted"><i className="st-dot off" />钉钉还没开</span>;
  if (!s.logged_in) return <span className="st warn-text"><i className="st-dot away" />{s.detail || "还没登录钉钉账号"}</span>;
  const who = [s.account_name, s.corp_name].filter(Boolean).join(" · ");
  if (s.ready) return <span className="st"><i className="st-dot online" />在线{who ? `（${who}）` : ""}</span>;
  return <span className="st warn-text"><i className="st-dot away" />{who ? `${who}：` : ""}{s.detail || "没连上"}</span>;
}

/** 登录钉钉账号：工作台给一个网址和确认码，用专用钉钉账号打开网址、核对确认码后点同意 */
function LoginBox({ account, notify, onDone }: { account: DingTalkState; notify: (text: string) => void; onDone: () => void }) {
  const [login, setLogin] = useState<DingTalkLogin | null>(null);
  const [busy, setBusy] = useState(false);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  // 等确认时每 3 秒看一次：同意了就刷新账号状态
  useEffect(() => {
    if (login?.state !== "waiting") return;
    const timer = setInterval(() => {
      fetchDingTalkLogin()
        .then((l) => {
          setLogin(l);
          if (l.state === "done") {
            notify("钉钉账号登录好了，开始收群消息");
            doneRef.current();
          }
        })
        .catch(() => undefined);
    }, 3000);
    return () => clearInterval(timer);
  }, [login?.state, notify]);

  // 页面刷新后接着显示还在等确认的那次登录
  useEffect(() => {
    fetchDingTalkLogin()
      .then((l) => l.state === "waiting" && setLogin(l))
      .catch(() => undefined);
  }, []);

  const start = async () => {
    setBusy(true);
    try {
      setLogin(await startDingTalkLogin());
    } catch (e) {
      notify(`开始登录失败：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    if (!window.confirm("退出后工作台收不到钉钉群消息，也发不了，确定退出这个钉钉账号吗？")) return;
    setBusy(true);
    try {
      await logoutDingTalk();
      notify("已退出钉钉账号");
      onDone();
    } catch (e) {
      notify(`退出失败：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  if (login?.state === "waiting") {
    return (
      <div className="dingtalk-login">
        <b>用工作台专用的钉钉账号确认登录</b>
        <ol>
          <li>
            点开这个网址，按页面提示用工作台专用的钉钉账号登录：
            {login.url ? (
              <a href={login.url} target="_blank" rel="noreferrer">{login.url}</a>
            ) : (
              <span className="muted">正在向钉钉要网址…</span>
            )}
          </li>
          {login.code && (
            <li>
              核对页面上的确认码是 <code className="login-code">{login.code}</code>
            </li>
          )}
          <li>选这个账号所在的组织，点同意。同意后这里会自动变成「在线」。</li>
        </ol>
        <p className="muted note">10 分钟内有效，过期了重新点「登录钉钉账号」就行。</p>
      </div>
    );
  }

  return (
    <div className="dingtalk-login-actions">
      {(login?.state === "failed" || login?.state === "expired") && (
        <span className="send-error">
          {login.state === "expired" ? "上次登录过期了，没有确认" : `上次登录没成功：${login.error ?? "原因不明"}`}
        </span>
      )}
      {account.logged_in ? (
        <button className="link" disabled={busy} onClick={logout} title="换账号或停用时用；退出后要重新登录才能收发">
          退出这个账号
        </button>
      ) : (
        <button className="primary" disabled={busy} onClick={start}>
          {busy ? "请稍候…" : "登录钉钉账号"}
        </button>
      )}
    </div>
  );
}

/** 团队设置 · 钉钉群：工作台用一个钉钉账号收发它所在群的消息；看账号在不在线、在哪些群，漏了可以补拉。 */
export default function DingTalkChats({ admin, notify }: { admin: boolean; notify: (text: string) => void }) {
  const [account, setAccount] = useState<DingTalkState | null | undefined>(undefined);
  const [chats, setChats] = useState<DingTalkChat[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(() => {
    fetchSendState()
      .then((s) => setAccount(s.dingtalk ?? null))
      .catch(() => setAccount(null));
    fetchDingTalkChats()
      .then(setChats)
      .catch((e: Error) => notify(`加载钉钉群失败：${e.message}`))
      .finally(() => setLoaded(true));
  }, [notify]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 30_000);
    return () => clearInterval(timer);
  }, [load]);

  const sync = async (c: DingTalkChat) => {
    setBusy(c.cid);
    try {
      const out = await syncDingTalkChat(c.cid);
      notify(out.created ? `补进来 ${out.created} 条消息` : "没有漏掉的消息");
      load();
    } catch (e) {
      notify(`补拉失败：${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const inGroups = chats.filter((c) => c.in_group);
  const testOnly = account?.allow_chats?.length ? new Set(account.allow_chats) : null;
  const receiveOnly = account?.receive_chats?.length ? account.receive_chats.length : 0;

  return (
    <div className="card fill">
      <div className="card-head">
        <div>
          <h3>钉钉群</h3>
          <p className="sub">
            {"工作台用一个专用的钉钉账号收发：这个账号在哪些客户群里，群里的消息就会进工作台，回复也以这个账号的名义直接发出，" +
              "不经过发送电脑，客户看不到机器人。把这个账号拉进客户群后，几分钟内群会出现在这里，并自动补进最近 3 天的消息。"}
          </p>
        </div>
      </div>
      <div className="feishu-bot">
        <span>钉钉账号：</span>
        <AccountState s={account} />
        {account?.last_event_at && <span className="muted">最近收到消息 {when(account.last_event_at)}</span>}
        {testOnly && <span className="badge warn">上线测试中：只往 {testOnly.size} 个测试群发</span>}
        {receiveOnly > 0 && <span className="badge warn">只收 {receiveOnly} 个测试群的消息</span>}
      </div>
      {admin && account?.enabled && <LoginBox account={account} notify={notify} onDone={load} />}
      <div className="table-wrap feishu-chats">
        <table className="t">
          <thead>
            <tr>
              <th>群名</th>
              <th>账号</th>
              <th>负责人</th>
              <th>消息</th>
              <th>最近消息</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {chats.map((c) => (
              <tr key={c.cid} className={c.in_group ? "" : "muted"}>
                <td className="group-cell">
                  {c.name || <span className="muted">未命名的群</span>}
                  {c.external && <span className="ext">外部</span>}
                  {testOnly?.has(c.cid) && <span className="badge send">测试群</span>}
                  {c.last_error && <div className="send-error">{c.last_error}</div>}
                </td>
                <td>
                  {c.in_group ? (
                    <span className="st"><i className="st-dot online" />在群里 · {when(c.joined_at)} 发现</span>
                  ) : (
                    <span className="st muted"><i className="st-dot off" />已不在群里 · {when(c.left_at)}</span>
                  )}
                  {c.in_group && c.receiving === false && <div className="muted note">测试期暂不收这个群的消息</div>}
                </td>
                <td>{c.owner?.name ?? <span className="muted">没设</span>}</td>
                <td className="muted">{c.message_count}</td>
                <td className="muted">{when(c.last_message_at)}</td>
                <td className="row-actions">
                  {admin && c.in_group && c.receiving !== false && (
                    <button
                      className="link"
                      disabled={busy === c.cid}
                      title="把这个群最近 3 天的消息再拉一遍，补上漏掉的（已经有的不会重复）"
                      onClick={() => sync(c)}
                    >
                      {busy === c.cid ? "补拉中…" : "补拉消息"}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {loaded && chats.length === 0 && (
          <p className="empty pad">
            {!account?.enabled
              ? "钉钉还没开，开通后这里会列出工作台钉钉账号所在的群"
              : account.logged_in
                ? "这个钉钉账号还不在任何群里。把它拉进客户群后，这里就会出现"
                : "先在上面登录工作台专用的钉钉账号"}
          </p>
        )}
      </div>
      {inGroups.length > 0 && (
        <p className="sub pad">
          账号在 {inGroups.length} 个群里{chats.length > inGroups.length ? `，另有 ${chats.length - inGroups.length} 个群已不在` : ""}。
        </p>
      )}
    </div>
  );
}
