import { invoke } from "@tauri-apps/api/core";

export type Pair = { name: string; value: string; secret: boolean };
export type Parsed = { envs: Pair[]; skipped: number };

/** Splits pasted `.env` text into pairs for the add form to show before anything is saved. */
export const parseEnv = (text: string): Promise<Parsed> => invoke<Parsed>("parse_env", { text });
