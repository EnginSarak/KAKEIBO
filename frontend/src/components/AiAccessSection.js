import React, { useEffect, useMemo, useState } from "react";
import { Bot, Check, Copy, KeyRound, Plug } from "lucide-react";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Separator } from "./ui/separator";
import { Switch } from "./ui/switch";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import { useApp } from "../context/AppContext";
import { removeAiGrant, saveAiGrant, subscribeToAiAccess } from "../lib/db";
import { createAccessKey, mcpUrl } from "../lib/ai-access";

// Only rendered for the owner. Read-only access for AI assistants: a connector address and access keys.
export function AiAccessSection() {
  const { user, t, settings } = useApp();
  const [grants, setGrants] = useState({});
  const [keyName, setKeyName] = useState("");
  const [creating, setCreating] = useState(false);
  const [newKey, setNewKey] = useState(null);
  const [copied, setCopied] = useState("");
  const [revoking, setRevoking] = useState(null);

  useEffect(() => {
    if (!user) return undefined;
    return subscribeToAiAccess(user.uid, setGrants);
  }, [user]);

  const list = useMemo(
    () => Object.entries(grants)
      .map(([id, grant]) => ({ id, ...grant }))
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || ""))),
    [grants]
  );

  const formatDate = (value) => {
    const parsed = new Date(value);
    if (!value || Number.isNaN(parsed.getTime())) return "";
    return new Intl.DateTimeFormat(
      settings.language === "en" ? "en-GB" : `${settings.language}-${settings.language.toUpperCase()}`,
      { day: "2-digit", month: "2-digit", year: "numeric" }
    ).format(parsed);
  };

  const copy = async (text, what) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      toast.success(t.aiCopied);
      setTimeout(() => setCopied((current) => (current === what ? "" : current)), 2000);
    } catch {
      toast.error(t.errorOccurred);
    }
  };

  const handleCreateKey = async () => {
    setCreating(true);
    try {
      const key = await createAccessKey();
      const name = keyName.trim().slice(0, 60) || t.aiKeyDefaultName;
      await saveAiGrant(user.uid, key.id, {
        kind: "key",
        name,
        tokenHash: key.tokenHash,
        createdAt: new Date().toISOString(),
      });
      setNewKey({ name, token: key.token });
      setKeyName("");
    } catch (error) {
      toast.error(t.errorOccurred, { description: error?.message });
    } finally {
      setCreating(false);
    }
  };

  const toggleWrite = async (grant, allowed) => {
    try {
      await saveAiGrant(user.uid, grant.id, { write: allowed });
    } catch (error) {
      toast.error(t.errorOccurred, { description: error?.message });
    }
  };

  const handleRevoke = async () => {
    if (!revoking) return;
    try {
      await removeAiGrant(user.uid, revoking.id);
      if (newKey && revoking.kind === "key") setNewKey(null);
      toast.success(t.aiRevoked);
    } catch (error) {
      toast.error(t.errorOccurred, { description: error?.message });
    } finally {
      setRevoking(null);
    }
  };

  const serverUrl = mcpUrl();

  return (
    <section className="space-y-4" data-testid="ai-access-section">
      <h2 className="text-sm font-medium text-muted-foreground uppercase tracking-wider">{t.aiAccess}</h2>

      <div className="rounded-2xl bg-card border border-border overflow-hidden">
        <div className="p-4 flex items-start gap-3">
          <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center flex-shrink-0">
            <Bot className="w-5 h-5 text-primary" />
          </div>
          <p className="text-sm text-muted-foreground">{t.aiAccessIntro}</p>
        </div>

        <Separator />

        <div className="p-4 space-y-2">
          <Label>{t.aiServerUrl}</Label>
          <div className="flex gap-2">
            <div
              className="flex-1 min-w-0 min-h-12 px-3 py-2 flex items-center rounded-md border border-input bg-muted/40 font-mono text-sm text-foreground break-all select-all"
              data-testid="ai-server-url"
            >
              {serverUrl}
            </div>
            <Button
              variant="outline"
              size="icon"
              className="h-12 w-12 flex-shrink-0"
              onClick={() => copy(serverUrl, "url")}
              aria-label={t.aiCopy}
              data-testid="ai-copy-url"
            >
              {copied === "url" ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{t.aiServerHint}</p>
        </div>
      </div>

      <div className="rounded-2xl bg-card border border-border overflow-hidden">
        <div className="p-4 space-y-3">
          <Label htmlFor="ai-key-name">{t.aiKeys}</Label>
          <div className="flex gap-2">
            <Input
              id="ai-key-name"
              value={keyName}
              onChange={(e) => setKeyName(e.target.value)}
              placeholder={t.aiKeyNamePlaceholder}
              maxLength={60}
              className="h-12"
              data-testid="ai-key-name"
            />
            <Button
              variant="outline"
              className="h-12"
              onClick={handleCreateKey}
              disabled={creating}
              data-testid="ai-key-create"
            >
              {creating ? "…" : t.aiKeyCreate}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{t.aiKeysHint}</p>

          {newKey && (
            <div className="rounded-xl border border-primary/30 bg-primary/5 p-3 space-y-2" data-testid="ai-new-key">
              <p className="text-sm font-medium text-foreground">{t.aiKeyNew} {newKey.name}</p>
              <div className="flex gap-2">
                <code className="flex-1 min-w-0 px-3 py-2 rounded-md bg-card border border-border text-xs font-mono break-all select-all">
                  {newKey.token}
                </code>
                <Button
                  variant="outline"
                  size="icon"
                  className="flex-shrink-0"
                  onClick={() => copy(newKey.token, "key")}
                  aria-label={t.aiCopy}
                  data-testid="ai-copy-key"
                >
                  {copied === "key" ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">{t.aiKeyOnce}</p>
              <Button size="sm" variant="ghost" className="px-0 h-auto" onClick={() => setNewKey(null)}>
                {t.aiKeyDone}
              </Button>
            </div>
          )}
        </div>
      </div>

      <div className="rounded-2xl bg-card border border-border overflow-hidden" data-testid="ai-grants">
        <div className="px-4 pt-4 pb-2">
          <Label>{t.aiGrants}</Label>
        </div>
        {list.length === 0 && <p className="px-4 pb-4 text-sm text-muted-foreground">{t.aiNoGrants}</p>}
        {list.map((grant, index) => (
          <div key={grant.id}>
            {index > 0 && <Separator />}
            <div className="p-4 flex items-center gap-3" data-testid={`ai-grant-${grant.id}`}>
              <div className="w-10 h-10 rounded-full bg-muted flex items-center justify-center flex-shrink-0">
                {grant.kind === "key" ? <KeyRound className="w-5 h-5 text-muted-foreground" /> : <Plug className="w-5 h-5 text-muted-foreground" />}
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-medium text-foreground truncate">{grant.name || t.aiKeyDefaultName}</p>
                <p className="text-xs text-muted-foreground truncate">
                  {[grant.kind === "key" ? t.aiKindKey : t.aiKindOauth, grant.redirectHost, formatDate(grant.createdAt)]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <label className="flex flex-col items-center gap-1 flex-shrink-0 text-[10px] text-muted-foreground">
                <Switch
                  checked={grant.write === true}
                  onCheckedChange={(allowed) => toggleWrite(grant, allowed)}
                  aria-label={t.aiAllowWrite}
                  data-testid={`ai-write-${grant.id}`}
                />
                {t.aiAllowWrite}
              </label>
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive hover:text-destructive flex-shrink-0"
                onClick={() => setRevoking(grant)}
                data-testid={`ai-revoke-${grant.id}`}
              >
                {t.aiRevoke}
              </Button>
            </div>
          </div>
        ))}
      </div>

      <AlertDialog open={Boolean(revoking)} onOpenChange={(open) => !open && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t.aiRevokeTitle}</AlertDialogTitle>
            <AlertDialogDescription>
              {revoking ? `${revoking.name || t.aiKeyDefaultName}: ` : ""}{t.aiRevokeText}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t.cancel}</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleRevoke}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="ai-revoke-confirm"
            >
              {t.aiRevoke}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

export default AiAccessSection;
