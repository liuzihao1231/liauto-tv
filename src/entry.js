// WeChat only needs the login form, not the player's decoders or audio engine.
if (location.hash.startsWith("#pair=")) {
  import("./PhoneLogin.jsx");
} else {
  import("./main.jsx");
}
