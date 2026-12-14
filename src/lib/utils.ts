export { cn } from "cn";

/** "1 env", "2 envs". */
export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;
