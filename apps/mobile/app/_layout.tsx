import { useEffect } from "react";
import { Platform } from "react-native";
import { Stack } from "expo-router";
import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { supabase } from "../lib/supabase";
import { VendorProvider, useVendor } from "../lib/vendor";
import { useColors } from "../components/ui";

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
});

// Registers this phone for free Expo push notifications (expiry alerts, approvals, report reminders).
function PushRegistration() {
  const { session } = useVendor();
  useEffect(() => {
    if (!session || !Device.isDevice) return;
    (async () => {
      if (Platform.OS === "android") await Notifications.setNotificationChannelAsync("default", { name: "default", importance: Notifications.AndroidImportance.DEFAULT });
      const { status } = await Notifications.requestPermissionsAsync();
      if (status !== "granted") return;
      const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } })?.eas?.projectId;
      if (!projectId) return;
      const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
      await supabase.from("push_tokens").upsert({ token, user_id: session.user.id });
    })().catch(() => {});
  }, [session?.user.id]);
  return null;
}

export default function Layout() {
  const c = useColors();
  return (
    <VendorProvider>
      <PushRegistration />
      <Stack screenOptions={{
        headerStyle: { backgroundColor: c.ink }, headerTintColor: c.bg, headerTitleStyle: { fontWeight: "700" },
        contentStyle: { backgroundColor: c.bg },
      }}>
        <Stack.Screen name="index" options={{ title: "360+" }} />
        <Stack.Screen name="sign-in" options={{ title: "Sign in" }} />
        <Stack.Screen name="onboarding" options={{ title: "Account setup" }} />
        <Stack.Screen name="documents" options={{ title: "My documents" }} />
        <Stack.Screen name="project/[id]" options={{ title: "Project" }} />
        <Stack.Screen name="scan" options={{ title: "Scan site QR" }} />
        <Stack.Screen name="checkout" options={{ title: "Check out" }} />
      </Stack>
    </VendorProvider>
  );
}
