// 旧系统的选人框：能直接打字，点开下面按组列出同事，名字、组名、拼音都能搜；多选时用顿号隔开
import { useEffect, useMemo, useRef, useState } from "react";
import { Check } from "lucide-react";
import { matchPerson } from "../staffMatch";
import { usePeople } from "./duty/PersonSelect";
import "./PeopleInput.css";

const SEP = /[、,，;；]/;
const names = (v: string) => [
  ...new Set(
    v
      .split(SEP)
      .map((n) => n.trim())
      .filter(Boolean),
  ),
];

export default function PeopleInput({
  value,
  onChange,
  multiple = false,
  placeholder,
  disabled,
  ariaLabel,
  className = "",
}: {
  value: string;
  onChange: (v: string) => void;
  multiple?: boolean;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}) {
  const people = usePeople();
  const [open, setOpen] = useState(false);
  const [group, setGroup] = useState("");
  const [up, setUp] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // 下面放不下（比如在弹窗底部）就往上弹
  const show = () => {
    const el = box.current;
    if (el && !open) {
      let top = 0,
        bottom = window.innerHeight;
      for (let p = el.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p).overflowY;
        if (o === "auto" || o === "scroll") {
          const r = p.getBoundingClientRect();
          top = Math.max(top, r.top);
          bottom = Math.min(bottom, r.bottom);
          break;
        }
      }
      const r = el.getBoundingClientRect();
      setUp(bottom - r.bottom < 240 && r.top - top > bottom - r.bottom);
    }
    setOpen(true);
  };
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, [open]);
  const selected = multiple ? names(value) : [value.trim()].filter(Boolean);
  // 多选时按最后一段还没打完的名字搜；已经是完整名字（或刚选完、末尾是顿号）就列全部
  const known = (n: string) => !!people?.some((p) => p.name === n);
  const last = multiple ? (SEP.test(value.slice(-1)) ? "" : (value.split(SEP).pop() ?? "").trim()) : value.trim();
  const query = last && !known(last) ? last : "";
  const groups = useMemo(() => [...new Set((people ?? []).map((p) => p.org_group || "未分组"))], [people]);
  const list = (people ?? []).filter(
    (p) => (!group || (p.org_group || "未分组") === group) && matchPerson(p.name, p.org_group, [p.email?.split("@")[0] ?? ""], query),
  );
  const pick = (name: string) => {
    if (!multiple) {
      onChange(name);
      setOpen(false);
      return;
    }
    const done = query ? selected.slice(0, -1) : selected;
    const next = done.includes(name) ? done.filter((n) => n !== name) : [...done, name];
    onChange(next.length ? next.join("、") + "、" : "");
  };
  return (
    <div className={`pp-input ${className}`} ref={box}>
      <input
        type="text"
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        placeholder={placeholder}
        autoComplete="off"
        onFocus={show}
        onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
        onChange={(e) => {
          onChange(e.target.value);
          show();
        }}
        onBlur={() => multiple && onChange(names(value).join("、"))}
      />
      {open && !disabled && (
        <div className={`pp-pop ${up ? "up" : ""}`} role="listbox">
          {groups.length > 1 && (
            <div className="pp-groups">
              {["", ...groups].map((g) => (
                <button key={g || "all"} type="button" className={group === g ? "on" : ""} onMouseDown={(e) => e.preventDefault()} onClick={() => setGroup(g)}>
                  {g || "全部"}
                </button>
              ))}
            </div>
          )}
          <div className="pp-list">
            {!people && <p className="pp-empty">正在读取同事…</p>}
            {people && !list.length && <p className="pp-empty">没有找到，可以直接填写</p>}
            {list.map((p) => (
              <button
                key={p.id}
                type="button"
                role="option"
                aria-selected={selected.includes(p.name)}
                className={selected.includes(p.name) ? "on" : ""}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(p.name)}
              >
                <span>{p.name}</span>
                <small>{p.org_group || "未分组"}</small>
                {selected.includes(p.name) && <Check size={14} />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
