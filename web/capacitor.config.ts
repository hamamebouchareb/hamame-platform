import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "app.hamame.med",
  appName: "Hamame",
  webDir: "capacitor-www",
  server: {
    url: "https://hamame.app",
    cleartext: false,
    allowNavigation: ["hamame.app", "*.hamame.app", "accounts.google.com"],
  },
  plugins: {
    SplashScreen: {
      launchAutoHide: true,
      backgroundColor: "#0a0e17",
    },
    StatusBar: {
      style: "DARK",
      backgroundColor: "#0a0e17",
    },
  },
};

export default config;
