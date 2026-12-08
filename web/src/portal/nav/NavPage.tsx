// 内部导航：按分类列出常用系统、资料、演示环境，能搜、能收藏；旧系统管理员在这里维护入口
import { useCallback, useEffect, useMemo, useState } from "react";
import { AppWindow, BookOpen, ChevronLeft, ChevronRight, ClipboardList, FileText, Globe, MonitorPlay, Pencil, Star, Wrench, type LucideIcon } from "lucide-react";
import { fetchPortalMe, rolesOf, type PortalUser } from "../api";
import { domainOf, fetchFavorites, fetchNavLinks, navType, previewSrc, reorderNavLinks, safeUrl, setFavorite, type NavLink, type NavType } from "./api";
import NavDialog from "./NavDialog";
import "../portal.css";
import "./nav.css";

const ICON: Record<NavType, LucideIcon> = {
  system: AppWindow,
  knowledge: BookOpen,
  demo: MonitorPlay,
  form: ClipboardList,
  document: FileText,
  tool: Wrench,
  other: Globe,
};
const FAV = "\u0000fav";
const ALL = "";

export default function NavPage({ notify }: { notify: (text: string) => void }) {
  const [me, setMe] = useState<PortalUser | null>(null);
  const [manage, setManage] = useState(false);
  const [links, setLinks] = useState<NavLink[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [favs, setFavs] = useState<Set<number> | null>(null);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState(ALL);
  const [editing, setEditing] = useState<{ link: NavLink | null; category: string } | null>(null);

  const canManage = rolesOf(me).some((r) => r === "super_admin" || r === "admin");

  useEffect(() => {
    fetchPortalMe().then(setMe).catch(() => {});
    fetchFavorites()
      .then((ids) => setFavs(new Set(ids)))
      .catch(() => setFavs(new Set()));
  }, []);

  const load = useCallback(() => {
    fetchNavLinks(manage)
      .then((l) => {
        setLinks(l);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [manage]);
  useEffect(load, [load]);

  const categories = useMemo(() => [...new Set((links ?? []).map((l) => l.category))], [links]);
  useEffect(() => {
    if (cat !== ALL && cat !== FAV && links && !categories.includes(cat)) setCat(ALL);
  }, [cat, categories, links]);

  const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = (links ?? []).filter(
    (l) =>
      (cat === ALL || (cat === FAV ? favs?.has(l.id) : l.category === cat)) &&
      terms.every((t) => [l.name, l.description, l.category, l.url].join(" ").toLowerCase().includes(t)),
  );
  // 全部、没搜索时按分类分段，收藏的另外放最前面
  const sections: { title: string; items: NavLink[]; category?: string }[] =
    cat === ALL && !terms.length
      ? [
          ...(!manage && favs?.size ? [{ title: "我的收藏", items: shown.filter((l) => favs.has(l.id)) }] : []),
          ...categories.map((c) => ({ title: c, items: shown.filter((l) => l.category === c), category: c })),
        ]
      : [{ title: "", items: shown }];

  const toggleFav = (l: NavLink) => {
    if (!favs) return;
    const on = !favs.has(l.id);
    const next = new Set(favs);
    if (on) next.add(l.id);
    else next.delete(l.id);
    setFavs(next);
    setFavorite(l.id, on).catch((e: Error) => {
      setFavs(favs);
      notify(`收藏没保存上：${e.message}`);
    });
  };

  // 同一分类里往前、往后挪一格
  const move = (l: NavLink, step: -1 | 1) => {
    if (!links) return;
    const same = links.filter((x) => x.category === l.category);
    const i = same.findIndex((x) => x.id === l.id);
    const j = i + step;
    if (j < 0 || j >= same.length) return;
    [same[i], same[j]] = [same[j], same[i]];
    const order = new Map(same.map((x, k) => [x.id, k + 1]));
    const before = links;
    const next = links.map((x) => (order.has(x.id) ? { ...x, order: order.get(x.id)! } : x));
    // 分类之间保持原来的先后，分类里按新顺序
    const rank = new Map(categories.map((c, k) => [c, k]));
    next.sort((a, b) => rank.get(a.category)! - rank.get(b.category)! || a.order - b.order);
    setLinks(next);
    reorderNavLinks(same.map((x) => ({ id: x.id, order: order.get(x.id)! }))).catch((e: Error) => {
      setLinks(before);
      notify(`顺序没保存上：${e.message}`);
    });
  };

  return (
    <div className="page-panel nv-page">
      <div className="nv-bar">
        <input className="group-search" placeholder="搜系统、资料或用途" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="tk-state nv-cats">
          <button className={cat === ALL ? "on" : ""} onClick={() => setCat(ALL)}>全部</button>
          {categories.map((c) => (
            <button key={c} className={cat === c ? "on" : ""} onClick={() => setCat(c)}>{c}</button>
          ))}
          {!manage && (
            <button className={cat === FAV ? "on" : ""} onClick={() => setCat(FAV)}>
              <Star size={13} /> 我的收藏
            </button>
          )}
        </div>
        {canManage && (
          <div className="nv-admin">
            {manage && (
              <button className="tk-btn primary" onClick={() => setEditing({ link: null, category: cat !== ALL && cat !== FAV ? cat : "" })}>
                新增入口
              </button>
            )}
            <button className={`tk-btn ${manage ? "nv-on" : ""}`} onClick={() => setManage((v) => !v)}>
              {manage ? "完成" : "管理入口"}
            </button>
          </div>
        )}
      </div>
      <div className="nv-scroll">
        {error && <p className="error pad">加载失败：{error}</p>}
        {!links && !error && <p className="empty pad">加载中…</p>}
        {links && !shown.length && (
          <div className="empty pad nv-none">
            {cat === FAV && !terms.length ? (
              <p>还没有收藏。点入口右下角的星星，常用的就会排在「全部」最前面。</p>
            ) : links.length ? (
              <p>没有对得上的入口，换个关键词试试。</p>
            ) : (
              <p>旧系统里还没有登记入口。</p>
            )}
            {(cat !== ALL || terms.length > 0) && links.length > 0 && (
              <button className="link" onClick={() => { setQ(""); setCat(ALL); }}>看全部入口</button>
            )}
          </div>
        )}
        {sections
          .filter((s) => s.items.length)
          .map((s) => (
            <section key={s.title || "all"} className="nv-sec">
              {s.title && (
                <h3>
                  {s.title}
                  <span className="muted">{s.items.length}</span>
                </h3>
              )}
              <div className="nv-grid">
                {s.items.map((l) => (
                  <Card
                    key={l.id}
                    l={l}
                    fav={!!favs?.has(l.id)}
                    manage={manage}
                    onFav={() => toggleFav(l)}
                    onEdit={() => setEditing({ link: l, category: l.category })}
                    onMove={s.category ? (step) => move(l, step) : undefined}
                    first={s.items[0] === l}
                    last={s.items[s.items.length - 1] === l}
                  />
                ))}
              </div>
            </section>
          ))}
      </div>
      {editing && (
        <NavDialog
          link={editing.link}
          category={editing.category}
          categories={categories}
          notify={notify}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </div>
  );
}

function Card({ l, fav, manage, onFav, onEdit, onMove, first, last }: {
  l: NavLink;
  fav: boolean;
  manage: boolean;
  onFav: () => void;
  onEdit: () => void;
  onMove?: (step: -1 | 1) => void;
  first: boolean;
  last: boolean;
}) {
  const type = navType(l);
  const Icon = ICON[type];
  const href = safeUrl(l.url);
  const src = previewSrc(l);
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [src]);
  return (
    <div className={`nv-card t-${type} ${l.is_active ? "" : "off"}`}>
      {manage ? (
        <button className="nv-cover" aria-label={`修改「${l.name}」`} onClick={onEdit} />
      ) : (
        href && <a className="nv-cover" href={href} target="_blank" rel="noopener noreferrer" aria-label={`打开「${l.name}」`} />
      )}
      <div className={`nv-shot ${src && !broken ? "" : "ph"}`}>
        {src && !broken ? (
          <img src={src} alt="" loading="lazy" onError={() => setBroken(true)} />
        ) : (
          <div className="nv-ph">
            <Icon size={28} strokeWidth={1.5} />
          </div>
        )}
        {!l.is_active && <span className="nv-off">已停用</span>}
      </div>
      <div className="nv-body">
        <span className="nv-ico">
          <Icon size={17} strokeWidth={1.9} />
        </span>
        <div className="nv-text">
          <b title={l.name}>{l.name}</b>
          <p title={l.description || l.url}>{l.description || domainOf(l.url)}</p>
        </div>
        {manage ? (
          <span className="nv-tools">
            {onMove && (
              <>
                <button className="nv-icon-btn" title="往前挪" disabled={first} onClick={() => onMove(-1)}>
                  <ChevronLeft size={16} />
                </button>
                <button className="nv-icon-btn" title="往后挪" disabled={last} onClick={() => onMove(1)}>
                  <ChevronRight size={16} />
                </button>
              </>
            )}
            <button className="nv-icon-btn" title="修改" onClick={onEdit}>
              <Pencil size={14} />
            </button>
          </span>
        ) : (
          <button className={`nv-icon-btn nv-star ${fav ? "on" : ""}`} title={fav ? "取消收藏" : "收藏"} aria-pressed={fav} onClick={onFav}>
            <Star size={16} />
          </button>
        )}
      </div>
    </div>
  );
}
