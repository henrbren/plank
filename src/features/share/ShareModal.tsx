import { useState, type ReactNode } from "react";
import { Check, Link2 } from "lucide-react";
import type { ShareMode } from "@shared/types";
import { Button, cn, Field, Input, Modal, useConfirm, useToast } from "@/components/ui";

export const SHARE_CHOICES: { id: ShareMode; title: string; body: string }[] = [
  { id: "off", title: "Ikke delt", body: "Bare folk i organisasjonen, inne i Plank." },
  { id: "login", title: "Innloggede", body: "Alle med en Plank-konto og lenken." },
  { id: "link", title: "Alle med lenken", body: "Ingen innlogging. Offentlig for den som har lenken." },
];

export function shareUrl(path: string, token: string | null) {
  return token ? `${window.location.origin}/${path}/${token}` : "";
}

/** Av, innloggede eller alle med lenken. Lagres med en gang et valg trykkes. */
export function ShareModal({
  title,
  mode,
  url,
  save,
  onClose,
  note,
  children,
}: {
  title: string;
  mode: ShareMode;
  url: string;
  save: (input: { mode?: ShareMode; rotate?: boolean }) => Promise<void>;
  onClose: () => void;
  /** Kort tekst under valgene om hva mottakeren ser */
  note: ReactNode;
  children?: ReactNode;
}) {
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  const [busy, setBusy] = useState(false);

  const run = async (input: { mode?: ShareMode; rotate?: boolean }) => {
    setBusy(true);
    try {
      await save(input);
      return true;
    } catch (err) {
      toast(err instanceof Error ? err.message : "Kunne ikke lagre delingen", "bad");
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={title}
      footer={
        <Button variant="ghost" onClick={onClose}>
          Lukk
        </Button>
      }
    >
      <div className="flex flex-col gap-2">
        {SHARE_CHOICES.map((choice) => (
          <button
            key={choice.id}
            type="button"
            disabled={busy}
            onClick={() => {
              if (choice.id !== mode) void run({ mode: choice.id });
            }}
            className={cn(
              "relative rounded-xl border p-3 pr-9 text-left transition-colors disabled:opacity-60",
              mode === choice.id ? "border-accent bg-accent-soft/50 ring-2 ring-accent/15" : "border-line bg-panel hover:border-line-strong",
            )}
          >
            <span className="block text-[13.5px] font-semibold">{choice.title}</span>
            <span className="mt-0.5 block text-[12.5px] leading-snug text-ink-2">{choice.body}</span>
            {mode === choice.id && <Check className="absolute top-3 right-3 size-4 text-accent" />}
          </button>
        ))}
      </div>
      <div className="mt-3 text-[12.5px] leading-relaxed text-muted">{note}</div>
      {mode !== "off" && url && (
        <div className="mt-3 flex flex-col gap-2">
          <Field label="Lenke">
            <Input readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
          </Field>
          <div className="flex gap-2">
            <Button
              size="sm"
              icon={<Link2 className="size-3.5" />}
              onClick={() => {
                void navigator.clipboard.writeText(url).then(
                  () => toast("Lenken er kopiert", "ok"),
                  () => toast("Kopier lenken fra feltet", "bad"),
                );
              }}
            >
              Kopier lenke
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                void (async () => {
                  const ok = await confirm({ title: "Ny lenke?", message: "Den gamle lenken slutter å virke.", confirm: "Erstatt lenken" });
                  if (!ok) return;
                  if (await run({ rotate: true })) toast("Ny lenke er klar", "ok");
                })();
              }}
            >
              Ny lenke
            </Button>
          </div>
        </div>
      )}
      {children}
      {dialog}
    </Modal>
  );
}
