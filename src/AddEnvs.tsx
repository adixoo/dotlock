import { useId, useRef, useState, type ClipboardEvent, type JSX } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AnimatePresence, motion } from "motion/react";
import { FileUpIcon, PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import SecretInput from "@/components/SecretInput";
import { parseEnv, type Pair, type Parsed } from "@/lib/env-api";
import { plural } from "@/lib/utils";

/** `manual` = the user picked secret/config, so auto-detection leaves it alone. */
type Row = Pair & { id: number; manual: boolean };

let nextId = 0;
const toRow = (pair: Pair): Row => ({ ...pair, id: nextId++, manual: false });
const emptyRow = () => toRow({ name: "", value: "", secret: false });
const GRID = "grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_11rem_2rem] items-center gap-3";

const readMessage = ({ envs, skipped }: Parsed) =>
  `${plural(envs.length, "variable")} read${skipped ? ` · ${plural(skipped, "line")} skipped` : ""}`;

type Props = {
  projects: string[];
  initialProject: string;
  initial: Parsed;
  busy: boolean;
  onSubmit: (envs: Pair[], project: string) => void;
};

/** Key/value form. Pasting `.env` text into a Key field or importing a file fills in one row per variable. */
/** Dialog body: render inside a shadcn `<Dialog>`, which owns opening and closing. */
export default function AddEnvs({ projects, initialProject, initial, busy, onSubmit }: Props): JSX.Element {
  const projectId = useId();
  const [project, setProject] = useState(initialProject);
  const [rows, setRows] = useState<Row[]>(() => (initial.envs.length ? initial.envs.map(toRow) : [emptyRow()]));
  const [note, setNote] = useState(() => (initial.envs.length ? readMessage(initial) : ""));
  const fileInput = useRef<HTMLInputElement>(null);

  const setRow = (id: number, patch: Partial<Row>) =>
    setRows((cur) => cur.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const classify = (r: Row) => invoke<boolean>("classify_env", { name: r.name.trim(), value: r.value });

  /** Re-guesses secret/config for a typed row, unless the user already chose. */
  async function detect(row: Row) {
    if (row.manual || !row.name.trim()) return;
    try {
      const secret = await classify(row);
      setRows((cur) => cur.map((r) => (r.id === row.id && !r.manual ? { ...r, secret } : r)));
    } catch (e) {
      setNote(String(e));
    }
  }

  /** Replaces row `id` (if given) with the parsed variables; a pasted name replaces a row of the same name. */
  async function fill(text: string, id?: number) {
    try {
      const parsed = await parseEnv(text);
      if (!parsed.envs.length) {
        setNote("No KEY=value lines found");
        return;
      }
      const names = new Set(parsed.envs.map((e) => e.name));
      setRows((cur) => [
        ...cur.filter((r) => r.id !== id && (r.name || r.value) && !names.has(r.name)),
        ...parsed.envs.map(toRow),
      ]);
      setNote(readMessage(parsed));
    } catch (e) {
      setNote(String(e));
    }
  }

  function onKeyPaste(e: ClipboardEvent<HTMLInputElement>, id: number) {
    const text = e.clipboardData.getData("text");
    if (!/[=\n]/.test(text)) return; // a plain name pastes normally
    e.preventDefault();
    void fill(text, id);
  }

  async function submit() {
    const filled = rows.filter((r) => r.name.trim() || r.value);
    if (filled.some((r) => !r.name.trim())) {
      setNote("Every value needs a key");
      return;
    }
    if (!filled.length) {
      setNote("Add at least one variable");
      return;
    }
    try {
      // re-detect auto rows now: a blur-triggered guess may not have landed before Save was clicked
      const pairs = await Promise.all(
        filled.map(async (r) => ({
          name: r.name.trim(),
          value: r.value,
          secret: r.manual ? r.secret : await classify(r),
        })),
      );
      onSubmit(pairs, project);
    } catch (e) {
      setNote(String(e));
    }
  }

  return (
    <DialogContent className="flex max-h-[88vh] flex-col gap-6 rounded-[20px] p-7 sm:max-w-5xl">
      <form
        className="flex min-h-0 flex-col gap-6"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-[22px] font-bold tracking-[-0.04em]">Add envs</DialogTitle>
          <DialogDescription>
            Paste a whole .env into any Key field. Secret or Config is picked for you; switch it per row if needed.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2">
          <Label htmlFor={projectId} className="text-muted-foreground">
            Project
          </Label>
          <Input
            id={projectId}
            list="projects"
            required
            placeholder="e.g. shop-app"
            value={project}
            onChange={(e) => setProject(e.target.value)}
            className="h-11 text-base"
          />
          <datalist id="projects">
            {projects.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
        </div>

        <div className="flex min-h-0 flex-col gap-3">
          <div className={`${GRID} text-sm text-muted-foreground`}>
            <span>Key</span>
            <span>Value</span>
            <span>Type</span>
          </div>
          <ul className="-mx-1 flex min-h-0 flex-col gap-2 overflow-y-auto px-1 py-1">
            <AnimatePresence initial={false}>
              {rows.map((r, i) => (
                <motion.li
                  key={r.id}
                  layout
                  initial={{ opacity: 0, y: -8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, x: -16 }}
                  transition={{ duration: 0.18, ease: "easeOut", delay: Math.min(i, 8) * 0.02 }}
                  className={GRID}
                >
                  <Input
                    autoFocus={i === rows.length - 1}
                    aria-label={`Key ${i + 1}`}
                    placeholder="CLIENT_KEY…"
                    spellCheck={false}
                    autoComplete="off"
                    value={r.name}
                    onChange={(e) => setRow(r.id, { name: e.target.value })}
                    onPaste={(e) => onKeyPaste(e, r.id)}
                    onBlur={() => detect(r)}
                    className="h-10 font-mono text-sm"
                  />
                  <SecretInput
                    aria-label={`Value ${i + 1}`}
                    what={`value ${i + 1}`}
                    placeholder="Enter a value"
                    value={r.value}
                    onChange={(value) => setRow(r.id, { value })}
                    onBlur={() => detect(r)}
                    className="h-10 font-mono text-sm"
                  />
                  <Tabs
                    value={r.secret ? "secret" : "config"}
                    onValueChange={(v) => setRow(r.id, { secret: v === "secret", manual: true })}
                    title={r.manual ? "Chosen by you" : "Detected automatically"}
                  >
                    <TabsList aria-label={`Type of row ${i + 1}`} className="w-full group-data-horizontal/tabs:h-10">
                      <TabsTrigger value="secret">Secret</TabsTrigger>
                      <TabsTrigger value="config">Config</TabsTrigger>
                    </TabsList>
                  </Tabs>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove row ${i + 1}`}
                    onClick={() => setRows((cur) => (cur.length > 1 ? cur.filter((x) => x.id !== r.id) : [emptyRow()]))}
                    className="text-muted-foreground"
                  >
                    <XIcon aria-hidden="true" />
                  </Button>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
          <Button type="button" variant="outline" size="lg" onClick={() => setRows((cur) => [...cur, emptyRow()])}>
            <PlusIcon aria-hidden="true" /> Add new variable
          </Button>
        </div>

        <AnimatePresence>
          {note && (
            <motion.p
              key={note}
              role="status"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="text-sm text-muted-foreground"
            >
              {note}
            </motion.p>
          )}
        </AnimatePresence>

        <DialogFooter className="-mx-7 -mb-7 items-center rounded-b-[20px] px-7 py-5 sm:justify-start">
          <Button type="button" variant="secondary" size="lg" onClick={() => fileInput.current?.click()}>
            <FileUpIcon aria-hidden="true" /> Import .env
          </Button>
          <input
            ref={fileInput}
            type="file"
            tabIndex={-1}
            aria-hidden="true"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) await fill(await file.text());
            }}
          />
          <span className="text-sm text-muted-foreground">or paste .env contents in a Key field</span>
          <span className="flex-1" />
          <DialogClose render={<Button type="button" variant="secondary" size="lg" />}>Cancel</DialogClose>
          <Button type="submit" size="lg" disabled={busy || !project.trim()} className="px-5">
            {busy ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
