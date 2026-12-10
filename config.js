const PRO = {
  apiUrl: "https://dropwarden-license.thomasdonline.workers.dev",
};

const THEMES = {
  green: ["#3be384", "#1fc46a"],
  violet: ["#b69cff", "#9877f5"],
  blue: ["#5cc8ff", "#2aa8f0"],
  amber: ["#ffc247", "#f0a514"],
  rose: ["#ff7eb6", "#ee5a9b"],
};

const DEFAULT_THEME = "green";

const LICENSE_KEY_PATTERN = /^DW-[0-9A-F]{8}(-[0-9A-F]{8}){3}$/;
const LICENSE_OFFLINE_LIMIT_MS = 7 * 24 * 60 * 60 * 1000;
const DEVICE_STORAGE_KEY = "deviceId";
const LICENSE_REQUEST_TIMEOUT_MS = 10000;
const BILLING_PORTAL_ORIGIN = "https://billing.stripe.com";

const proAvailable = () => PRO.apiUrl !== "";
const isPro = (license) => license?.valid === true;
