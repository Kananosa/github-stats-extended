using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "card", worker = (
      compatibilityDate = "2026-01-31",
      modules = [(name = "card.js", esModule = embed "build/card.js")],
      globalOutbound = "fixtures"
    )),
    (name = "fixtures", worker = (
      compatibilityDate = "2026-01-31",
      modules = [(name = "fixtures.js", esModule = embed "build/fixtures.js")]
    ))
  ],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "card")]
);
