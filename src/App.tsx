import { useState, type JSX } from "react";
import { invoke } from "@tauri-apps/api/core";
import Unlock from "./Unlock";
import Vault, { type Env } from "./Vault";

export default function App(): JSX.Element {
  const [envs, setEnvs] = useState<Env[] | null>(null);

  if (!envs) return <Unlock onUnlock={setEnvs} />;
  return <Vault envs={envs} setEnvs={setEnvs} onLock={() => invoke("lock").finally(() => setEnvs(null))} />;
}
