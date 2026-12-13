import React, { useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { ShieldCheck, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../components/ui/button";
import { useApp } from "../context/AppContext";
import { LoginPage } from "./AuthPages";
import { saveAiGrant, removeAiGrant } from "../lib/db";
import { approveClient, describeClient, newGrantId } from "../lib/ai-access";

const PASSED_ON = ["client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "scope", "resource"];

const readParams = () => {
  const search = new URLSearchParams(window.location.search);
  return Object.fromEntries([...PASSED_ON, "response_type"].map((key) => [key, search.get(key) || ""]));
};

function Frame({ children }) {
  return (
    <div className="min-h-[100dvh] bg-background flex items-center justify-center px-4 py-10" data-testid="oauth-consent-page">
      <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} className="w-full max-w-md space-y-6">
        <div className="flex justify-center">
          <img src="/kakeibo-logo-light.svg" alt="Kakeibo" className="h-10 dark:hidden" />
          <img src="/kakeibo-logo-dark.svg" alt="Kakeibo" className="h-10 hidden dark:block" />
        </div>
        <div className="rounded-2xl bg-card border border-border p-6 space-y-5">{children}</div>
      </motion.div>
    </div>
  );
}

// The authorization step of OAuth for MCP clients. Only the owner can approve; everyone else sees nothing to approve.
export function OAuthConsentPage({ navigate }) {
  const { user, bankSyncAvailable, t, settings, logout } = useApp();
  const params = useMemo(readParams, []);
  const [client, setClient] = useState(null);
  const [problem, setProblem] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const complete = params.response_type === "code" && params.client_id && params.redirect_uri
      && params.code_challenge && params.code_challenge_method === "S256";
    if (!complete) {
      setProblem(true);
      return;
    }
    let active = true;
    describeClient(params.client_id, params.redirect_uri)
      .then((described) => active && setClient(described))
      .catch(() => active && setProblem(true));
    return () => { active = false; };
  }, [params]);

  const leaveWith = (target) => window.location.replace(target);

  const deny = () => {
    if (!client) return;
    const target = new URL(params.redirect_uri);
    target.searchParams.set("error", "access_denied");
    if (params.state) target.searchParams.set("state", params.state);
    leaveWith(target.toString());
  };

  const allow = async () => {
    setBusy(true);
    const grantId = newGrantId();
    try {
      await saveAiGrant(user.uid, grantId, {
        kind: "oauth",
        name: client.client_name,
        redirectHost: client.redirect_host,
        createdAt: new Date().toISOString(),
      });
      const idToken = await user.getIdToken();
      const body = Object.fromEntries(PASSED_ON.map((key) => [key, params[key]]));
      const { redirect_to: target } = await approveClient(idToken, { ...body, grant_id: grantId });
      leaveWith(target);
    } catch (error) {
      removeAiGrant(user.uid, grantId).catch(() => {});
      toast.error(t.aiConsentFailed, { description: error?.message });
      setBusy(false);
    }
  };

  if (problem) {
    return (
      <Frame>
        <p className="text-foreground" data-testid="oauth-consent-invalid">{t.aiConsentInvalid}</p>
      </Frame>
    );
  }

  if (!client) {
    return (
      <div className="h-[100dvh] bg-background flex items-center justify-center">
        <div className="w-10 h-10 rounded-full border-[3px] border-primary/20 border-t-primary animate-spin" />
      </div>
    );
  }

  if (!user) {
    return (
      <LoginPage
        language={settings.language}
        onBack={deny}
        onSuccess={() => {}}
        onSwitchToSignup={() => navigate?.("/signup")}
        onForgotPassword={() => navigate?.("/forgot-password")}
      />
    );
  }

  if (!bankSyncAvailable) {
    return (
      <Frame>
        <p className="text-foreground" data-testid="oauth-consent-unavailable">{t.aiConsentUnavailable}</p>
        <div className="flex gap-3">
          <Button variant="outline" className="flex-1 h-12" onClick={deny}>{t.aiConsentDeny}</Button>
          <Button variant="outline" className="flex-1 h-12" onClick={() => logout()}>{t.aiConsentOtherAccount}</Button>
        </div>
      </Frame>
    );
  }

  return (
    <Frame>
      <div className="flex items-center gap-3">
        <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center flex-shrink-0">
          <ShieldCheck className="w-6 h-6 text-primary" />
        </div>
        <h1 className="font-heading text-xl font-bold text-foreground">{t.aiConsentTitle}</h1>
      </div>

      <div className="space-y-2">
        <p className="text-foreground">
          <span className="font-semibold" data-testid="oauth-client-name">{client.client_name}</span> {t.aiConsentText}
        </p>
        <p className="text-sm text-muted-foreground">{t.aiConsentReadOnly}</p>
      </div>

      <div className="rounded-xl bg-muted/50 px-3 py-2.5 text-sm space-y-0.5">
        <p className="text-muted-foreground">{t.aiConsentRedirect}</p>
        <p className="font-medium text-foreground break-all" data-testid="oauth-redirect-host">{client.redirect_host}</p>
      </div>

      {user.email && <p className="text-xs text-muted-foreground break-all">{user.email}</p>}

      <div className="flex gap-3">
        <Button variant="outline" className="flex-1 h-12" onClick={deny} disabled={busy} data-testid="oauth-deny">
          {t.aiConsentDeny}
        </Button>
        <Button className="flex-1 h-12 bg-primary hover:bg-primary/90" onClick={allow} disabled={busy} data-testid="oauth-allow">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : t.aiConsentAllow}
        </Button>
      </div>

      <p className="text-xs text-muted-foreground text-center">{t.aiConsentRevokeHint}</p>
    </Frame>
  );
}

export default OAuthConsentPage;
