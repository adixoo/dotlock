import { useId, type JSX } from "react";
import { Label } from "@/components/ui/label";
import SecretInput from "./SecretInput";

type Props = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
};

/** Labelled, required password input with a show/hide eye button. */
export default function PasswordField({ label, value, onChange, autoFocus }: Props): JSX.Element {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id} className="text-muted-foreground">
        {label}
      </Label>
      <SecretInput
        id={id}
        required
        autoFocus={autoFocus}
        value={value}
        onChange={onChange}
        className="h-11 text-base"
      />
    </div>
  );
}
