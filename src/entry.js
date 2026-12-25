window.addEventListener("hashchange", () => {
  if (/^#(pair|bind|admin)=/.test(location.hash)) location.reload();
});
if (document.documentElement.dataset.manager) {
  import("./Manager.jsx");
} else if (/^#(pair|bind)=/.test(location.hash)) {
  import("./PhoneLogin.jsx");
} else {
  import("./main.jsx");
}
