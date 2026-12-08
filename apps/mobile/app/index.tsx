import { useCallback } from "react";
import { Pressable, RefreshControl, ScrollView, View } from "react-native";
import { Redirect, router, useFocusEffect } from "expo-router";
import { Button, Card, H, Notice, Stamp, T, useColors } from "../components/ui";
import { daysUntil, fmtDate, supabase } from "../lib/supabase";
import { useVendor } from "../lib/vendor";

const STAGE: Record<string, [string, "ok" | "warn" | "mute"]> = {
  boq_due: ["BOQ due", "mute"], boq_review: ["BOQ in review", "warn"], contract_to_sign: ["Contract to sign", "warn"],
  awaiting_mobilization: ["Awaiting mobilization", "warn"], mobilized: ["Mobilized", "ok"],
};

export default function Home() {
  const v = useVendor();
  const c = useColors();
  useFocusEffect(useCallback(() => { v.reload(); }, []));

  if (v.loading) return null;
  if (!v.session) return <Redirect href="/sign-in" />;
  if (!v.vendor) return (
    <View style={{ padding: 16 }}>
      <Notice bad text="No vendor invitation found for this email. Ask your Gohit 360 admin to invite you, then sign in again." />
      <Button title="Sign out" ghost onPress={() => supabase.auth.signOut()} />
    </View>);
  if (v.vendor.status === "invited" || v.vendor.status === "rejected") return <Redirect href="/onboarding" />;

  const expired = v.docs.filter((d) => d.status === "approved" && d.expires_on && daysUntil(d.expires_on) < 0);
  const soon = v.docs.filter((d) => d.status === "approved" && d.expires_on && daysUntil(d.expires_on) >= 0 && daysUntil(d.expires_on) <= 30);

  return (
    <ScrollView contentContainerStyle={{ padding: 16 }} refreshControl={<RefreshControl refreshing={false} onRefresh={v.reload} />}>
      <H size={26}>{v.vendor.company}</H>
      {v.vendor.status === "submitted" && <Notice text="Your profile is with Gohit 360 for approval. Contract documents unlock once approved." />}
      {expired.map((d) => <Notice key={d.id} bad text={`${d.name} expired ${fmtDate(d.expires_on)}. Upload a valid replacement. Site check-in is blocked until it's approved.`} />)}
      {soon.map((d) => <Notice key={d.id} text={`${d.name} expires in ${daysUntil(d.expires_on!)} days. Upload the renewal.`} />)}

      {v.openVisitProject && (
        <Card><T tone="ok">You are checked in on site.</T>
          <Button title="Scan QR to check out" onPress={() => router.push("/scan")} /></Card>)}

      <H>Projects</H>
      {v.assignments.map((a) => {
        const [label, tone] = STAGE[a.stage];
        return (
          <Pressable key={a.id} onPress={() => router.push({ pathname: "/project/[id]", params: { id: a.id } })}>
            <Card>
              <T>{a.projects.name}</T>
              <T mute small>{a.projects.address}</T>
              <Stamp label={v.vendor!.status === "approved" ? label : "Waiting for approval"} tone={v.vendor!.status === "approved" ? tone : "mute"} />
            </Card>
          </Pressable>);
      })}
      {!v.assignments.length && <T mute>No active projects.</T>}

      {v.assignments.some((a) => a.stage === "mobilized") && !v.openVisitProject && (
        <Button title="Scan site QR to check in" onPress={() => router.push("/scan")} disabled={expired.length > 0} />)}
      <View style={{ height: 12 }} />
      <Button title="My documents" ghost onPress={() => router.push("/documents")} />
      <Button title="Sign out" ghost onPress={() => supabase.auth.signOut()} />
      <T small mute>{"\n"}Signed in as {v.session.user.email}</T>
      <View style={{ height: 1, backgroundColor: c.line, marginTop: 8 }} />
    </ScrollView>
  );
}
