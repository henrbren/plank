import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocation, useSearchParams } from "react-router";
import type { LucideIcon } from "lucide-react";
import {
  BookOpen,
  Bot,
  Boxes,
  Building2,
  CalendarClock,
  ClipboardList,
  FileSearch,
  FolderCheck,
  Gift,
  Hammer,
  KeyRound,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
  Truck,
  Users,
  WandSparkles,
  Wrench,
} from "lucide-react";
import { FOCUS_LABEL, type Focus } from "@shared/focus";
import type { Showcase, ShowcaseIdea } from "@shared/types";
import { useOrg, useOrgApi } from "@/lib/app";
import { Button, Card, CardHeader, cn, Modal, Textarea } from "@/components/ui";
import { useBuild } from "./useShowcase";

const ICONS: Record<string, LucideIcon> = {
  kontrollregister: ShieldCheck,
  avvik: TriangleAlert,
  mangler: FileSearch,
  kontrollkalender: CalendarClock,
  tilsynsmappe: FolderCheck,
  byggkort: Building2,
  feilmelding: Hammer,
  pult: KeyRound,
  utleie: KeyRound,
  serviceplan: CalendarClock,
  leverandorer: Truck,
  styrerapport: ClipboardList,
  vedlikeholdsplan: Wrench,
  overlevering: BookOpen,
  beboerinfo: Users,
  garantier: ShieldCheck,
  komponentregister: Boxes,
  agent: Bot,
};

const EXAMPLE: Record<Focus, string> = {
  compliance: "F.eks. «En sjekkliste for brannvernrunden, med avvik som blir oppgaver»",
  fdv: "F.eks. «En oversikt over alle ventilasjonsaggregater med filterbytte og leverandør»",
  utleie: "F.eks. «En side per bygg jeg kan sende til nye leietakere»",
  styre: "F.eks. «En årsoversikt over hva styret har gjort med bygget»",
};

function action(idea: ShowcaseIdea): string {
  if (idea.kind === "agent") return "Slå på";
  if (idea.key === "utleie") return "Slå på";
  if (idea.key === "pult") return "Åpne";
  return idea.kind === "instant" ? "Lag siden" : "Bygg";
}

/** «Bygg ditt eget»: forslag med kundens egne tall, og fritt felt for alt annet */
export function Studio({ data }: { data: Showcase }) {
  const { isAdmin } = useOrg();
  const call = useOrgApi();
  const { build, busy } = useBuild();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const [text, setText] = useState("");
  const [confirm, setConfirm] = useState<ShowcaseIdea | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const ideas = data.ideas.filter((i) => isAdmin || (i.kind !== "agent" && i.key !== "utleie"));

  useEffect(() => {
    if (location.hash === "#studio") ref.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [location.hash]);

  // Lenker fra ukesbrevet: ?bygg=<forslag>&fra=epost
  useEffect(() => {
    const from = params.get("fra");
    const key = params.get("bygg");
    if (!from && !key) return;
    if (from === "epost") void call("/showcase/events", { body: { step: "digest_opened", detail: key ?? undefined } }, false).catch(() => undefined);
    const idea = key ? data.ideas.find((i) => i.key === key) : undefined;
    if (idea) {
      setConfirm(idea);
      ref.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    params.delete("fra");
    params.delete("bygg");
    setParams(params, { replace: true });
  }, [params, setParams, data.ideas, call]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim().length < 3) return;
    void build(null, text).then(() => setText(""));
  };

  return (
    <div ref={ref} id="studio" className="mb-6 scroll-mt-6">
      <Card>
        <CardHeader
          title="Bygg ditt eget"
          icon={<WandSparkles className="size-4" />}
          action={
            data.gift.available ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-2.5 py-1 text-[12px] font-medium text-accent">
                <Gift className="size-3.5" />
                Første side er gratis
              </span>
            ) : undefined
          }
        />
        <p className="-mt-1 mb-4 max-w-2xl text-[13px] text-ink-2">
          Agentene lager sider, skjemaer og rapporter av dataene deres, og de holder seg oppdatert. Forslagene er tilpasset {FOCUS_LABEL[data.focus].toLowerCase()} og det som står i dokumentene.
        </p>

        <div className="grid gap-2 @xl:grid-cols-2 @4xl:grid-cols-3">
          {ideas.map((idea, i) => {
            const Icon = ICONS[idea.key] ?? Sparkles;
            const running = busy === idea.key;
            return (
              <button
                key={idea.key}
                type="button"
                disabled={busy != null}
                onClick={() => void build(idea)}
                style={{ animationDelay: `${40 + i * 40}ms` }}
                className={cn(
                  "rise-in group flex flex-col rounded-xl border border-line bg-bg p-3.5 text-left transition-colors hover:border-line-strong hover:bg-panel-2 disabled:cursor-wait",
                  confirm?.key === idea.key && "border-accent",
                )}
              >
                <span className="flex items-center gap-2.5">
                  <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-lg", idea.kind === "agent" ? "bg-panel-2 text-ink-2" : "bg-accent-soft text-accent")}>
                    <Icon className="size-3.5" />
                  </span>
                  <span className="min-w-0 text-[13.5px] font-medium">{idea.title}</span>
                </span>
                <span className="mt-1.5 line-clamp-2 text-[12.5px] text-muted">{idea.pitch}</span>
                <span className="mt-auto pt-3 text-[12px] font-medium text-accent opacity-80 group-hover:opacity-100">{running ? "Starter …" : `${action(idea)} →`}</span>
              </button>
            );
          })}
        </div>

        <form onSubmit={submit} className="mt-4 flex flex-col gap-2 @xl:flex-row @xl:items-start">
          <Textarea
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) submit(e);
            }}
            placeholder={`Beskriv det du trenger. ${EXAMPLE[data.focus]}`}
            className="min-h-[60px] flex-1 resize-none"
          />
          <Button type="submit" variant="primary" icon={<WandSparkles className="size-4" />} loading={busy === "egen"} disabled={text.trim().length < 3 || busy != null}>
            Bygg
          </Button>
        </form>
        <p className="mt-2 text-[12px] text-muted">
          Du ser agenten bygge i panelet. Siden havner i sidemenyen, og du kan be agenten endre den.
          {data.pages > 0 && ` Dere har ${data.pages === 1 ? "1 side" : `${data.pages} sider`} fra før.`}
        </p>
      </Card>

      <Modal
        open={confirm != null}
        onClose={() => setConfirm(null)}
        title={confirm?.title ?? ""}
        footer={
          <>
            <Button onClick={() => setConfirm(null)}>Ikke nå</Button>
            <Button
              variant="primary"
              icon={<WandSparkles className="size-4" />}
              onClick={() => {
                const idea = confirm;
                setConfirm(null);
                if (idea) void build(idea);
              }}
            >
              {confirm ? action(confirm) : "Bygg"}
            </Button>
          </>
        }
      >
        <p className="text-[13.5px] text-ink-2">{confirm?.pitch}</p>
        {confirm?.kind === "page" && (
          <p className="mt-2 text-[12.5px] text-muted">
            Agenten bygger siden av dokumentene deres mens du ser på.{data.gift.available ? " Den første er gratis." : ""}
          </p>
        )}
      </Modal>
    </div>
  );
}
