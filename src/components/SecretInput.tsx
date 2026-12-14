import { useState, type ComponentProps, type JSX } from "react";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type Props = Omit<ComponentProps<"input">, "type" | "onChange" | "value"> & {
  value: string;
  onChange: (value: string) => void;
  /** Names what is hidden, for the eye button's screen-reader label. */
  what?: string;
};

/** Input that starts masked, with an eye button that shows or hides it. */
export default function SecretInput({ value, onChange, what = "password", className, ...rest }: Props): JSX.Element {
  const [visible, setVisible] = useState(false);
  const Icon = visible ? EyeOffIcon : EyeIcon;

  return (
    <span className="relative block">
      <Input
        {...rest}
        type={visible ? "text" : "password"}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn("pr-10", className)}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={() => setVisible(!visible)}
        aria-label={`${visible ? "Hide" : "Show"} ${what}`}
        aria-pressed={visible}
        className="absolute inset-y-0 right-1 my-auto text-muted-foreground"
      >
        <Icon aria-hidden="true" />
      </Button>
    </span>
  );
}
