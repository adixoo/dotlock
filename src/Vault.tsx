import { useEffect, useState, type JSX, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AnimatePresence, motion } from "motion/react";
import {
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  FolderInputIcon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { plural } from "@/lib/utils";
import { parseEnv, type Pair, type Parsed } from "@/lib/env-api";
import AddEnvs from "./AddEnvs";

export type Env = { id: string; name: string; value: string; project: string; group: string; secret: boolean };
type AddResult = { envs: Env[]; added: number; updated: number };
type Kind = "all" | "secret" | "config";

const IDLE_LOCK_MS = 5 * 60_000;
const MASK = "••••••••••••";
const EASE = [0.22, 1, 0.36, 1] as const;

/** One `.env` line, quoted when the value would not survive unquoted. */
function toEnvLine({ name, value }: Env) {
  if (!/[\s#"'`]/.test(value)) return `${name}=${value}`;
  return `${name}="${value.replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
}

const uniqueSorted = (values: string[]) => [...new Set(values)].sort();

const toggle = (set: Set<string>, id: string) => {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
};

/** One sidebar filter row; `actions` replace the count on hover or focus. */
function NavItem(props: { label: string; count: number; active: boolean; onPick: () => void; actions?: ReactNode }) {
  const revealOnHover = "group-focus-within/item:opacity-100 group-hover/item:opacity-100";
  return (
    <div className="group/item relative">
      <Button
        variant={props.active ? "secondary" : "ghost"}
        onClick={props.onPick}
        aria-current={props.active}
        className={`h-9 w-full justify-between px-3 font-normal ${props.active ? "" : "text-muted-foreground"}`}
      >
        <span className="truncate">{props.label}</span>
        <span
          className={`tabular-nums ${props.actions ? "group-focus-within/item:opacity-0 group-hover/item:opacity-0" : ""}`}
        >
          {props.count}
        </span>
      </Button>
      {props.actions && (
        <span className={`absolute top-1/2 right-1.5 flex -translate-y-1/2 opacity-0 ${revealOnHover}`}>
          {props.actions}
        </span>
      )}
    </div>
  );
}

type Props = { envs: Env[]; setEnvs: (envs: Env[]) => void; onLock: () => void };

export default function Vault({ envs, setEnvs, onLock }: Props): JSX.Element {
  const [project, setProject] = useState<string | null>(null);
  const [grouped, setGrouped] = useState(false);
  const [kind, setKind] = useState<Kind>("all");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [addOpen, setAddOpen] = useState(false);
  // `key` remounts the form so each opening starts fresh
  const [addInit, setAddInit] = useState<{ parsed: Parsed; key: number }>({ parsed: { envs: [], skipped: 0 }, key: 0 });
  const [moveTo, setMoveTo] = useState<string | null>(null); // null = move field hidden
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  // kept apart from `projectEditOpen` so the dialog text stays put while it closes
  const [projectEdit, setProjectEdit] = useState<{ mode: "rename" | "delete"; name: string }>({
    mode: "rename",
    name: "",
  });
  const [projectEditOpen, setProjectEditOpen] = useState(false);
  const [newName, setNewName] = useState("");

  const projects = uniqueSorted(envs.map((e) => e.project));
  const inProject = envs.filter((e) => !project || e.project === project);
  const groups = uniqueSorted(inProject.map((e) => e.group));
  const q = query.trim().toLowerCase();
  const visible = inProject.filter(
    (e) => (kind === "all" || e.secret === (kind === "secret")) && (!q || e.name.toLowerCase().includes(q)),
  );
  const chosen = envs.filter((e) => selected.has(e.id));
  const byGroup = project !== null && grouped;
  // Sections of the list: one per group when grouping, else a single untitled one.
  const sections: [string | null, Env[]][] = byGroup
    ? groups
        .map((g): [string, Env[]] => [g, visible.filter((e) => e.group === g)])
        .filter(([, list]) => list.length > 0)
    : [[null, visible]];

  function openAdd(parsed: Parsed) {
    setAddInit((cur) => ({ parsed, key: cur.key + 1 }));
    setAddOpen(true);
  }

  // Lock after a few idle minutes.
  useEffect(() => {
    let timer = setTimeout(onLock, IDLE_LOCK_MS);
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(onLock, IDLE_LOCK_MS);
    };
    const events = ["mousemove", "mousedown", "keydown", "wheel"] as const;
    events.forEach((ev) => window.addEventListener(ev, reset));
    return () => {
      clearTimeout(timer);
      events.forEach((ev) => window.removeEventListener(ev, reset));
    };
  }, [onLock]);

  // Ctrl+V anywhere outside a text field opens the add form with the pasted variables.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea")) return;
      const text = e.clipboardData?.getData("text") ?? "";
      if (text.includes("="))
        parseEnv(text).then(openAdd, (err: unknown) => toast.add({ title: String(err), type: "error" }));
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMoveTo(null);
      setConfirmDelete(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** Runs a vault command with a toast for the outcome; resolves to undefined when it failed. */
  async function call<T>(cmd: string, args: Record<string, unknown>, done: (r: T) => string): Promise<T | undefined> {
    setBusy(true);
    try {
      const r = await invoke<T>(cmd, args);
      toast.add({ title: done(r), type: "success" });
      return r;
    } catch (e) {
      toast.add({ title: String(e), type: "error" });
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  function afterChange(next: Env[] | undefined) {
    if (!next) return;
    setEnvs(next);
    setSelected(new Set());
    setMoveTo(null);
    setConfirmDelete(false);
  }

  function editProject(mode: "rename" | "delete", name: string) {
    setProjectEdit({ mode, name });
    setNewName(name);
    setProjectEditOpen(true);
  }

  async function removeProject() {
    const { name } = projectEdit;
    const next = await call<Env[]>("delete_project", { project: name }, () => `Deleted project ${name}`);
    if (!next) return;
    if (project === name) setProject(null);
    afterChange(next);
    setProjectEditOpen(false);
  }

  async function renameProject() {
    const { name } = projectEdit;
    const to = newName.trim();
    const next = await call<Env[]>("rename_project", { project: name, name: to }, () => `Renamed ${name} to ${to}`);
    if (!next) return;
    if (project === name) setProject(to);
    setEnvs(next);
    setProjectEditOpen(false);
  }

  async function add(pairs: Pair[], into: string) {
    const r = await call<AddResult>(
      "add_envs",
      { envs: pairs, project: into },
      (r) => `Added ${r.added} · updated ${r.updated}`,
    );
    if (!r) return;
    setEnvs(r.envs);
    setAddOpen(false);
  }

  const copy = (text: string, what: string) => call("copy_text", { text }, () => `${what} copied · clears in 30s`);

  /** Props for a checkbox that selects all of `list`, or clears it when all are already selected. */
  function selectAllProps(list: Env[]) {
    const n = list.filter((e) => selected.has(e.id)).length;
    const all = list.length > 0 && n === list.length;
    return {
      checked: all,
      indeterminate: n > 0 && !all,
      onCheckedChange: () => {
        const next = new Set(selected);
        list.forEach((e) => (all ? next.delete(e.id) : next.add(e.id)));
        setSelected(next);
      },
    };
  }

  return (
    <div className="flex h-full">
      <nav aria-label="Filters" className="flex w-60 shrink-0 flex-col overflow-y-auto border-r p-3">
        <p className="flex items-center gap-2.5 px-3 pt-2 pb-2 text-[22px] font-bold tracking-[-0.04em]">
          <img src="/logo.svg" alt="" className="size-8" />
          Dotlock
        </p>
        <p className="px-3 pt-4 pb-1.5 text-xs font-medium text-muted-foreground">Projects</p>
        <div className="flex flex-col gap-0.5">
          <NavItem label="All" count={envs.length} active={!project} onPick={() => setProject(null)} />
          {projects.map((p) => (
            <NavItem
              key={p}
              label={p}
              count={envs.filter((e) => e.project === p).length}
              active={project === p}
              onPick={() => setProject(p)}
              actions={
                <>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Rename project ${p}`}
                    onClick={() => editProject("rename", p)}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <PencilIcon aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Delete project ${p}`}
                    onClick={() => editProject("delete", p)}
                    className="text-muted-foreground hover:text-destructive"
                  >
                    <Trash2Icon aria-hidden="true" />
                  </Button>
                </>
              }
            />
          ))}
        </div>
        <Button variant="secondary" size="lg" onClick={onLock} className="mt-auto">
          <LockIcon aria-hidden="true" /> Lock
        </Button>
      </nav>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center gap-3 p-4">
          <span className="relative min-w-48 flex-1">
            <SearchIcon
              aria-hidden="true"
              className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="search"
              placeholder="Search names"
              aria-label="Search names"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-10 pl-9"
            />
          </span>
          <Tabs value={kind} onValueChange={(v) => setKind(v as Kind)}>
            <TabsList aria-label="Kind" className="group-data-horizontal/tabs:h-10">
              <TabsTrigger value="all">All</TabsTrigger>
              <TabsTrigger value="secret">Secrets</TabsTrigger>
              <TabsTrigger value="config">Config</TabsTrigger>
            </TabsList>
          </Tabs>
          <Button size="lg" onClick={() => openAdd({ envs: [], skipped: 0 })} className="h-10 px-4">
            <PlusIcon aria-hidden="true" /> Add envs
          </Button>
        </header>

        <div className="flex items-center gap-3 border-b px-7 pb-3 text-xs text-muted-foreground">
          <Checkbox aria-label="Select all shown" {...selectAllProps(visible)} />
          <span>{visible.length} shown</span>
          {project && (
            <label className="ml-auto flex cursor-pointer items-center gap-2 text-sm text-foreground">
              <Switch checked={grouped} onCheckedChange={setGrouped} />
              Group
            </label>
          )}
        </div>

        <ul className="flex-1 overflow-y-auto px-3 pt-2 pb-28">
          {visible.length === 0 && (
            <li className="p-10 text-center text-muted-foreground">
              {envs.length === 0 ? "No envs yet. Press Ctrl+V anywhere or use Add envs." : "Nothing matches."}
            </li>
          )}
          {sections.flatMap(([title, list]) => [
            title && (
              <li
                key={`group:${title}`}
                className="sticky top-0 z-10 flex items-center gap-3 bg-background px-4 pt-4 pb-1.5 text-xs font-medium text-muted-foreground"
              >
                <Checkbox aria-label={`Select all in ${title}`} {...selectAllProps(list)} />
                <span className="flex gap-2">
                  <span className="text-foreground">{title}</span>
                  <span className="tabular-nums">{list.length}</span>
                </span>
              </li>
            ),
            ...list.map((e) => {
              const shown = !e.secret || revealed.has(e.id);
              return (
                <li key={e.id} className="flex items-center gap-3 rounded-lg px-4 py-2 transition-colors hover:bg-card">
                  <Checkbox
                    aria-label={`Select ${e.name}`}
                    checked={selected.has(e.id)}
                    onCheckedChange={() => setSelected(toggle(selected, e.id))}
                  />
                  <span className="w-72 shrink-0 truncate font-mono text-sm">{e.name}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-sm text-muted-foreground">
                    {shown ? e.value || "(empty)" : MASK}
                  </span>
                  {!byGroup && (
                    <Badge variant="secondary" className="hidden text-muted-foreground lg:inline-flex">
                      {project ? e.group : `${e.project} / ${e.group}`}
                    </Badge>
                  )}
                  <Badge variant={e.secret ? "default" : "outline"} className="w-14 justify-center">
                    {e.secret ? "secret" : "config"}
                  </Badge>
                  <span className="flex w-16 justify-end">
                    {e.secret && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`${revealed.has(e.id) ? "Hide" : "Show"} ${e.name}`}
                        onClick={() => setRevealed(toggle(revealed, e.id))}
                        className="text-muted-foreground"
                      >
                        {revealed.has(e.id) ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Copy ${e.name}`}
                      onClick={() => copy(e.value, e.name)}
                      className="text-muted-foreground"
                    >
                      <CopyIcon aria-hidden="true" />
                    </Button>
                  </span>
                </li>
              );
            }),
          ])}
        </ul>
      </main>

      <AnimatePresence>
        {chosen.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 32, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 32, scale: 0.96 }}
            transition={{ duration: 0.25, ease: EASE }}
            className="fixed bottom-6 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full border bg-card p-2 pl-5 shadow-[0_10px_30px_rgb(0_0_0/0.5)]"
          >
            <motion.span
              key={chosen.length}
              initial={{ y: -6, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              className="pr-2 text-sm tabular-nums"
            >
              {chosen.length} selected
            </motion.span>
            <Button
              size="lg"
              disabled={busy}
              onClick={() => copy(chosen.map(toEnvLine).join("\n"), `${chosen.length} envs`)}
            >
              <CopyIcon aria-hidden="true" /> Copy as .env
            </Button>
            {moveTo === null ? (
              <Button size="lg" variant="secondary" disabled={busy} onClick={() => setMoveTo("")}>
                <FolderInputIcon aria-hidden="true" /> Move
              </Button>
            ) : (
              <form
                className="flex gap-2"
                onSubmit={async (ev) => {
                  ev.preventDefault();
                  afterChange(
                    await call<Env[]>("move_envs", { ids: [...selected], group: moveTo }, () => `Moved to ${moveTo}`),
                  );
                }}
              >
                <Input
                  autoFocus
                  list="groups"
                  aria-label="Group name"
                  placeholder="Group"
                  value={moveTo}
                  onChange={(ev) => setMoveTo(ev.target.value)}
                  className="h-9 w-36 rounded-full"
                />
                <datalist id="groups">
                  {groups.map((g) => (
                    <option key={g} value={g} />
                  ))}
                </datalist>
                <Button type="submit" size="lg" variant="secondary" disabled={busy || !moveTo.trim()}>
                  Move
                </Button>
              </form>
            )}
            <Button
              size="lg"
              variant={confirmDelete ? "destructive" : "secondary"}
              disabled={busy}
              onClick={async () => {
                if (!confirmDelete) {
                  setConfirmDelete(true);
                  return;
                }
                const n = chosen.length;
                afterChange(await call<Env[]>("delete_envs", { ids: [...selected] }, () => `Deleted ${n}`));
              }}
            >
              <Trash2Icon aria-hidden="true" /> {confirmDelete ? `Really delete ${chosen.length}?` : "Delete"}
            </Button>
            <Button size="icon-lg" variant="ghost" aria-label="Clear selection" onClick={() => afterChange(envs)}>
              <XIcon aria-hidden="true" />
            </Button>
          </motion.div>
        )}
      </AnimatePresence>

      <Dialog open={projectEditOpen} onOpenChange={setProjectEditOpen}>
        <DialogContent className="gap-5 rounded-[20px] p-6 sm:max-w-md">
          {projectEdit.mode === "delete" ? (
            <>
              <DialogHeader>
                <DialogTitle className="text-lg font-semibold">Delete project {projectEdit.name}?</DialogTitle>
                <DialogDescription>
                  Its {plural(envs.filter((e) => e.project === projectEdit.name).length, "env")} will be removed from
                  the vault. This cannot be undone.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter className="-mx-6 -mb-6 rounded-b-[20px] px-6 py-4">
                <DialogClose render={<Button type="button" variant="secondary" size="lg" />}>Cancel</DialogClose>
                <Button variant="destructive" size="lg" disabled={busy} onClick={removeProject}>
                  <Trash2Icon aria-hidden="true" /> Delete project
                </Button>
              </DialogFooter>
            </>
          ) : (
            <form
              className="flex flex-col gap-5"
              onSubmit={(ev) => {
                ev.preventDefault();
                void renameProject();
              }}
            >
              <DialogHeader>
                <DialogTitle className="text-lg font-semibold">Rename project</DialogTitle>
                <DialogDescription>Its envs and groups stay as they are.</DialogDescription>
              </DialogHeader>
              <Input
                autoFocus
                aria-label="Project name"
                value={newName}
                onChange={(ev) => setNewName(ev.target.value)}
                onFocus={(ev) => ev.target.select()}
                className="h-10"
              />
              <DialogFooter className="-mx-6 -mb-6 rounded-b-[20px] px-6 py-4">
                <DialogClose render={<Button type="button" variant="secondary" size="lg" />}>Cancel</DialogClose>
                <Button
                  type="submit"
                  size="lg"
                  disabled={busy || !newName.trim() || newName.trim() === projectEdit.name}
                  className="px-5"
                >
                  Rename
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <AddEnvs
          key={addInit.key}
          projects={projects}
          initialProject={project ?? ""}
          initial={addInit.parsed}
          busy={busy}
          onSubmit={add}
        />
      </Dialog>
    </div>
  );
}
