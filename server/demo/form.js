// Shared submit handler for the demo forms: checks required fields, posts the
// values to the demo site's own server and shows a confirmation.
document.querySelectorAll("form[data-demo-form]").forEach((form) => {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const error = form.querySelector(".error");
    const missing = [...form.querySelectorAll("[required]")].filter((el) =>
      el.type === "checkbox" ? !el.checked : el.type === "radio" ? !form.querySelector(`input[name="${el.name}"]:checked`) : !el.value.trim());
    if (missing.length) {
      error.textContent = `Please fill all required fields (${missing.length} missing).`;
      return;
    }
    error.textContent = "";
    const data = Object.fromEntries(new FormData(form).entries());
    data._form = form.dataset.demoForm;
    const res = await fetch("/api/submit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
    const { ref } = await res.json();
    form.style.display = "none";
    const ok = document.querySelector(".success");
    ok.querySelector(".ref").textContent = ref;
    ok.classList.add("show");
    window.scrollTo(0, 0);
  });
});
