import { useEffect, useState, type JSX, type SubmitEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { motion } from "motion/react";
import { Button } from "@/components/ui/button";
import PasswordField from "@/components/PasswordField";
import type { Env } from "./Vault";

type VaultInfo = { path: string; exists: boolean };

export default function Unlock({ onUnlock }: { onUnlock: (envs: Env[]) => void }): JSX.Element {
  const [info, setInfo] = useState<VaultInfo | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    invoke<VaultInfo>("vault_info").then(setInfo, (e: unknown) => setError(String(e)));
  }, []);

  const creating = info?.exists === false;

  async function submit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (creating && password !== confirm) {
      setError("Passwords do not match");
      return;
    }
    setBusy(true);
    setError("");
    try {
      onUnlock(await invoke<Env[]>("unlock", { password }));
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  }

  return (
    <main className="grid h-full place-items-center p-8">
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
        className="grid w-full max-w-4xl gap-5 md:grid-cols-2"
      >
        <motion.div
          initial={{ opacity: 0, scale: 0.97 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.6, delay: 0.05, ease: [0.22, 1, 0.36, 1] }}
          className="hidden flex-col justify-end rounded-[30px] bg-gradient-to-br from-gradient-violet via-gradient-indigo to-gradient-night p-8 md:flex"
        >
          <img
            src="/logo.svg"
            alt=""
            className="mb-auto size-16 rounded-[18px] shadow-[0_8px_24px_rgb(0_0_0/0.35)] ring-1 ring-white/25"
          />
          <p className="text-[62px] leading-[0.95] font-medium tracking-[-0.05em]">Your .env, locked.</p>
          <p className="mt-4 text-lg text-foreground/70">KeePass KDBX4 · Argon2id · AES-256</p>
        </motion.div>

        <form onSubmit={submit} className="flex flex-col gap-5 rounded-[20px] bg-card p-8">
          <div className="flex flex-col gap-2">
            <h1 className="text-[32px] leading-tight font-medium tracking-[-0.03em]">
              {creating ? "Create your vault" : "Unlock vault"}
            </h1>
            <p className="text-sm text-muted-foreground">
              {creating
                ? "Pick a master password. It cannot be recovered, so keep it safe."
                : "Enter your master password."}
            </p>
          </div>

          <PasswordField label="Master password" value={password} onChange={setPassword} autoFocus />
          {creating && <PasswordField label="Confirm password" value={confirm} onChange={setConfirm} />}

          {error && (
            <motion.p
              role="alert"
              initial={{ opacity: 0, x: -6 }}
              animate={{ opacity: 1, x: [6, -4, 2, 0] }}
              transition={{ duration: 0.3 }}
              className="text-sm text-destructive"
            >
              {error}
            </motion.p>
          )}

          <Button type="submit" size="lg" disabled={busy || !info} className="self-start px-5">
            {busy ? "Working…" : creating ? "Create vault" : "Unlock"}
          </Button>

          {info && <p className="mt-auto pt-6 text-xs break-all text-muted-foreground">{info.path}</p>}
        </form>
      </motion.div>
    </main>
  );
}
