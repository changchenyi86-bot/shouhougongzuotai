import { useCallback, useEffect, useState } from "react";
import {
  addTeam,
  agentLabel,
  editSendAgent,
  fetchSendAccounts,
  fetchSendAgents,
  fetchStaff,
  fetchTeams,
  removeSendAgent,
  type SendAgent,
  type Staff,
  type Team,
} from "./api";
import ScanDialog, { scanShort } from "./WecomScan";

type Account = { account_id: string; name: string | null; last_seen: string | null };

function seen(iso: string) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  return new Date().toDateString() === d.toDateString()
    ? time
    : `${d.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" })} ${time}`;
}

/** #team/scan/<发送电脑> 直接打开那台的二维码（泡泡告警卡片上的按钮用） */
export function scanFromHash(): string | null {
  return location.hash.startsWith("#team/scan/") ? decodeURIComponent(location.hash.slice("#team/scan/".length)) : null;
}

function StateCell({ a, onScan }: { a: SendAgent; onScan: () => void }) {
  if (a.online && a.scan) {
    return (
      <span className="st warn-text">
        <i className="st-dot away" />
        {scanShort(a.scan)}
        <button className="scan-btn" onClick={onScan}>
          {a.scan.kind === "verify" || a.scan.kind === "login" ? "看二维码扫码" : "看画面"}
        </button>
      </span>
    );
  }
  if (a.ready) return <span className="st"><i className="st-dot online" />可以发送</span>;
  if (a.online) return <span className="st warn-text"><i className="st-dot away" />{a.detail || "企业微信未就绪"}</span>;
  return <span className="st muted"><i className="st-dot off" />离线 · 最近 {seen(a.last_seen)}</span>;
}

/** 团队设置 · 发送号：每台发送电脑登录的是哪个企业微信号、属于哪个组。 */
export default function SendAgents({ notify }: { notify: (text: string) => void }) {
  const [agents, setAgents] = useState<SendAgent[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [newTeamFor, setNewTeamFor] = useState<string | null>(null);
  const [newTeam, setNewTeam] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [scanning, setScanning] = useState<string | null>(null);
  const [people, setPeople] = useState<Staff[]>([]);

  const load = useCallback(() => {
    Promise.all([fetchSendAgents(), fetchSendAccounts(), fetchTeams(), fetchStaff()])
      .then(([a, acc, t, s]) => {
        setAgents(a);
        setAccounts(acc);
        setTeams(t.filter((x) => !x.is_dev)); // 开发组不接群，发送号不归它
        setPeople(s.filter((x) => x.active && x.role !== "developer")); // 开发看不到扫码，不当手机持有人
      })
      .catch((e: Error) => notify(`加载失败：${e.message}`))
      .finally(() => setLoaded(true));
  }, [notify]);

  useEffect(() => {
    load();
    const timer = setInterval(() => fetchSendAgents().then(setAgents).catch(() => undefined), 5_000);
    return () => clearInterval(timer);
  }, [load]);

  const save = async (
    a: SendAgent,
    body: { account_id?: string | null; team_id?: string | null; takes_groups?: boolean; holder_id?: string | null },
    done: string,
  ) => {
    setBusy(a.agent_id);
    try {
      await editSendAgent(a.agent_id, body);
      notify(done);
      load();
    } catch (e) {
      notify(`保存失败：${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const createTeam = async (a: SendAgent) => {
    const name = newTeam.trim();
    if (!name) return;
    setBusy(a.agent_id);
    try {
      const team = await addTeam(name);
      await editSendAgent(a.agent_id, { team_id: team.id });
      notify(`已新建「${team.name}」，${a.agent_id} 归到这个组`);
      setNewTeamFor(null);
      setNewTeam("");
      load();
    } catch (e) {
      notify(`新建分组失败：${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const remove = async (a: SendAgent) => {
    setBusy(a.agent_id);
    try {
      await removeSendAgent(a.agent_id);
      notify(`已移除 ${a.agent_id}`);
      setRemoving(null);
      load();
    } catch (e) {
      notify(`移除失败：${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const accountName = (id: string) => accounts.find((x) => x.account_id === id)?.name;

  return (
    <div className="card fill">
      <div className="card-head">
        <div>
          <h3>发送号</h3>
          <p className="sub">
            每台发送电脑登录一个企业微信号。回复由处理这个问题的同事所在组的号发；同组在群里有几个号时，用这个群固定的主号（默认取最近在群里回复过的，管理员可以在会话页输入框下面改）。
            主号发不了先自动换同组的号；同组都不行，会先问同事要不要改用别组的号，不会自己换。
          </p>
          <p className="sub">
            发送电脑按登录的企业微信号的名字显示。「手机在谁手上」：这个号要扫码时（被踢下线、弹出扫码验证），泡泡除了发给告警接收人，也单独提醒他，他也能在工作台看这台的二维码、扫码。
          </p>
          <p className="sub">
            勾了「所在群归本组」的号（如中台运维专用的号）：它在的群，新会话分给它所属的组。这个组在群里有负责人（如按任务表绑的运维）时先给负责人，他不在线给组里在线、手上最少的人。
            几个组的这种号在同一个群时，每组各分一人一起处理，各用本组的号回复；一人点结束只是他那边结束。
          </p>
        </div>
      </div>
      <div className="table-wrap">
        <table className="t">
          <thead>
            <tr>
              <th>发送电脑</th>
              <th>现在</th>
              <th>登录的企业微信号</th>
              <th title="这个号要扫码时，泡泡也提醒他；他也能在工作台看这台的二维码">手机在谁手上</th>
              <th>所属组</th>
              <th title="这个号在的群，新会话分给它所属的组">所在群归本组</th>
              <th>版本</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {agents.map((a) => {
              const learned = a.account_source === "learned" && a.account_id;
              return (
                <tr key={a.agent_id}>
                  <td className="group-cell">
                    <b>{agentLabel(a)}</b>
                    {agentLabel(a) !== a.agent_id && <div className="muted agent-pc">{a.agent_id}</div>}
                  </td>
                  <td>
                    <StateCell a={a} onScan={() => setScanning(a.agent_id)} />
                  </td>
                  <td>
                    <select
                      value={a.account_source === "admin" && a.account_id ? a.account_id : ""}
                      disabled={busy === a.agent_id}
                      onChange={(e) =>
                        save(
                          a,
                          { account_id: e.target.value || null },
                          e.target.value
                            ? `${a.agent_id} 登录的号设为 ${accountName(e.target.value) ?? e.target.value}`
                            : `${a.agent_id} 改回自动认号`,
                        )
                      }
                    >
                      <option value="">
                        {learned ? `自动认出：${a.account_name ?? a.account_id}` : "自动认（发出第一条后认出）"}
                      </option>
                      {a.account_source === "admin" && a.account_id && !accounts.some((x) => x.account_id === a.account_id) && (
                        <option value={a.account_id}>{a.account_name ?? a.account_id}</option>
                      )}
                      {accounts.map((x) => (
                        <option key={x.account_id} value={x.account_id}>
                          {x.name ?? x.account_id}
                          {x.name ? `（${x.account_id}）` : ""}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <select
                      aria-label={`${agentLabel(a)} 的手机在谁手上`}
                      value={a.holder_id ?? ""}
                      disabled={busy === a.agent_id}
                      onChange={(e) => {
                        const who = people.find((p) => p.id === e.target.value);
                        save(
                          a,
                          { holder_id: e.target.value || null },
                          who ? `${agentLabel(a)} 要扫码时也会提醒${who.name}` : `${agentLabel(a)} 要扫码时只提醒告警接收人`,
                        );
                      }}
                    >
                      <option value="">没设（只提醒告警接收人）</option>
                      {a.holder_id && !people.some((p) => p.id === a.holder_id) && (
                        <option value={a.holder_id}>{a.holder_name ?? "已停用的同事"}</option>
                      )}
                      {people.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                          {p.team ? `（${p.team.name}）` : ""}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    {newTeamFor === a.agent_id ? (
                      <span className="inline-new">
                        <input
                          autoFocus
                          maxLength={32}
                          placeholder="组名，如 中台运维"
                          value={newTeam}
                          onChange={(e) => setNewTeam(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") createTeam(a);
                            if (e.key === "Escape") setNewTeamFor(null);
                          }}
                        />
                        <button className="primary" disabled={busy === a.agent_id || !newTeam.trim()} onClick={() => createTeam(a)}>
                          保存
                        </button>
                        <button disabled={busy === a.agent_id} onClick={() => setNewTeamFor(null)}>取消</button>
                      </span>
                    ) : (
                      <select
                        value={a.team_id ?? ""}
                        disabled={busy === a.agent_id}
                        onChange={(e) => {
                          if (e.target.value === "__new") {
                            setNewTeam("");
                            setNewTeamFor(a.agent_id);
                            return;
                          }
                          const team = teams.find((t) => t.id === e.target.value);
                          save(a, { team_id: e.target.value || null }, team ? `${a.agent_id} 归到「${team.name}」` : `${a.agent_id} 改为不分组`);
                        }}
                      >
                        <option value="">不分组</option>
                        {teams.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                        <option value="__new">＋ 新建分组…</option>
                      </select>
                    )}
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`${a.agent_id} 所在的群归本组`}
                      checked={!!a.takes_groups}
                      disabled={busy === a.agent_id || !a.team_id}
                      title={a.team_id ? "这个号在的群，新会话分给它所属的组" : "先选所属组"}
                      onChange={(e) =>
                        save(
                          a,
                          { takes_groups: e.target.checked },
                          e.target.checked
                            ? `${agentLabel(a)} 所在的群，新会话分给「${a.team_name ?? "本组"}」`
                            : `${agentLabel(a)} 所在的群不再单独分给本组`,
                        )
                      }
                    />
                  </td>
                  <td className="muted">{a.version ?? "—"}</td>
                  <td>
                    {!a.online &&
                      (removing === a.agent_id ? (
                        <span className="inline-new">
                          <button className="danger" disabled={busy === a.agent_id} onClick={() => remove(a)}>确认移除</button>
                          <button onClick={() => setRemoving(null)}>取消</button>
                        </span>
                      ) : (
                        <button className="link" title="这台电脑不用了（比如换了电脑名）。它再连上会重新出现" onClick={() => setRemoving(a.agent_id)}>
                          移除
                        </button>
                      ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {loaded && agents.length === 0 && <p className="empty pad">还没有发送电脑连上工作台</p>}
      </div>
      {scanning && (
        <ScanDialog
          agentId={scanning}
          notify={notify}
          onClose={() => setScanning(null)}
        />
      )}
      {agents.length > 0 && (
        <p className="sub pad">
          共 {agents.length} 台，{agents.filter((a) => a.ready).length} 台可以发送：
          {agents.filter((a) => a.ready).map(agentLabel).join("、") || "暂时没有"}
        </p>
      )}
    </div>
  );
}
