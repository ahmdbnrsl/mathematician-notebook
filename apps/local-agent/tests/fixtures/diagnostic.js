"use strict";
const input = document.querySelector("#capability");
const button = document.querySelector("#probe");
const status = document.querySelector("#status");
button.addEventListener("click", async () => {
  const capability = input.value;
  input.value = "";
  button.disabled = true;
  status.textContent = "Checking…";
  try {
    const response = await fetch("/probe", {
      method: "POST",
      headers: { "Content-Type": "text/plain", "X-Session-Capability": capability },
      body: "probe",
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
    });
    status.textContent = response.ok ? "Probe accepted" : `Probe rejected (${response.status})`;
  } catch {
    status.textContent = "Request failed";
  } finally {
    button.disabled = false;
  }
});
window.addEventListener("pagehide", () => { input.value = ""; });
