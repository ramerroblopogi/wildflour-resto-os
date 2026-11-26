export const homePage = (req, res) => {
  if (req.user) return res.redirect("/dashboard");
  return res.render("home", { title: "Welcome" });
};
