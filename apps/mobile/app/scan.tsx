import { useEffect, useRef, useState } from "react";
import { Alert, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Location from "expo-location";
import { router, useLocalSearchParams } from "expo-router";
import { Button, T } from "../components/ui";
import { errText, supabase, tokenFromQr } from "../lib/supabase";
import { useVendor } from "../lib/vendor";

async function position() {
  const { status } = await Location.requestForegroundPermissionsAsync();
  if (status !== "granted") throw new Error("Location permission is needed to check in on site.");
  const p = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
  return { lat: p.coords.latitude, lng: p.coords.longitude };
}

// Scans the posted site QR. Opening a threesixtyplus://scan?t=... link (phone camera) lands here too.
export default function Scan() {
  const params = useLocalSearchParams<{ t?: string }>();
  const v = useVendor();
  const [perm, requestPerm] = useCameraPermissions();
  const [busy, setBusy] = useState(false);
  const handled = useRef(false);

  async function handle(token: string) {
    if (handled.current) return;
    handled.current = true; setBusy(true);
    try {
      if (v.openVisitProject) { router.replace({ pathname: "/checkout", params: { t: token } }); return; }
      const { lat, lng } = await position();
      const { error } = await supabase.rpc("check_in", { p_qr: token, lat, lng });
      if (error) throw error;
      await v.reload();
      Alert.alert("Checked in", "Your arrival time and location are recorded.");
      router.back();
    } catch (e) {
      Alert.alert("Check-in failed", errText(e));
      handled.current = false;
    }
    setBusy(false);
  }

  useEffect(() => { if (params.t) handle(params.t); }, [params.t]);

  if (!perm) return null;
  if (!perm.granted) return (
    <View style={{ padding: 16 }}>
      <T>Camera access is needed to scan the site QR code.</T>
      <Button title="Allow camera" onPress={requestPerm} />
    </View>);

  return (
    <View style={{ flex: 1 }}>
      <CameraView style={{ flex: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
        onBarcodeScanned={busy ? undefined : ({ data }) => {
          const t = tokenFromQr(data);
          if (t) handle(t);
        }} />
      <View style={{ padding: 16 }}>
        <T>{busy ? "Recording…" : v.openVisitProject ? "Scan the site sign to check out." : "Point the camera at the QR sign at the site entrance."}</T>
      </View>
    </View>
  );
}
