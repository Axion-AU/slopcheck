const express = require("express");
const app = express();

app.get("/hello", (req, res) => {
  const name = req.query.name || "world";
  res.send("<h1>Hello " + name + "</h1>");
});

app.get("/preview", (req, res) => {
  const body = req.query.body || "";
  document.getElementById("preview").innerHTML = body;
  res.send(body);
});

app.get("/compute", (req, res) => {
  const result = eval(req.query.expr);
  res.send(String(result));
});

app.post("/assign", (req, res) => {
  const value = req.body.value as any;
  res.send(String(value));
});

module.exports = app;
