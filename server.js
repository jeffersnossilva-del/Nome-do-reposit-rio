const express = require("express");
const path = require("path");
const { Pool } = require("pg");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL
    ? { rejectUnauthorized: false }
    : false
});

app.set("trust proxy", 1);
app.use(express.json());

app.use(session({
  store: new PgSession({
    pool,
    tableName: "user_sessions",
    createTableIfMissing: true
  }),
  secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex"),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 8 * 60 * 60 * 1000
  }
}));

app.use(express.static(__dirname));

function proteger(req, res, next) {
  if (req.session.admin) return next();
  res.status(401).json({ erro: "Faça login primeiro." });
}

async function iniciarBanco() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS produtos (
      id SERIAL PRIMARY KEY,
      nome VARCHAR(200) NOT NULL,
      categoria VARCHAR(100) NOT NULL,
      preco NUMERIC(10,2) NOT NULL,
      criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query("ALTER TABLE produtos ADD COLUMN IF NOT EXISTS descricao TEXT");
  await pool.query("ALTER TABLE produtos ADD COLUMN IF NOT EXISTS capa_url TEXT");
  await pool.query("ALTER TABLE produtos ADD COLUMN IF NOT EXISTS arquivo_url TEXT");

  await pool.query(`
    CREATE TABLE IF NOT EXISTS pedidos (
      id UUID PRIMARY KEY,
      produto_id INTEGER NOT NULL REFERENCES produtos(id),
      valor NUMERIC(10,2) NOT NULL,
      status VARCHAR(30) NOT NULL DEFAULT 'pending',
      mp_payment_id VARCHAR(100),
      criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  console.log("Banco conectado e tabelas prontas.");
}

app.get("/api/status", (req, res) => {
  res.json({ loja: "MUNDO DIGITAL", status: "online" });
});

app.get("/api/produtos", async (req, res) => {
  try {
    const r = await pool.query(`
      SELECT id,nome,categoria,preco,descricao,capa_url,criado_em
      FROM produtos ORDER BY id DESC
    `);
    res.json(r.rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ erro: "Erro ao buscar produtos." });
  }
});

app.post("/api/admin/login", (req, res) => {
  const senha = String(req.body.senha || "");
  const correta = process.env.ADMIN_PASSWORD || "";

  if (!correta) {
    return res.status(503).json({
      erro: "Configure ADMIN_PASSWORD no Render."
    });
  }

  const a = Buffer.from(senha);
  const b = Buffer.from(correta);

  const ok = a.length === b.length &&
    crypto.timingSafeEqual(a, b);

  if (!ok) {
    return res.status(401).json({ erro: "Senha incorreta." });
  }

  req.session.admin = true;
  res.json({ ok: true });
});

app.post("/api/admin/logout", (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

function validar(body) {
  const nome = String(body.nome || "").trim();
  const categoria = String(body.categoria || "").trim();
  const preco = Number(body.preco);

  if (!nome || !categoria || !Number.isFinite(preco) || preco <= 0) {
    return null;
  }

  return {
    nome,
    categoria,
    preco,
    descricao: String(body.descricao || ""),
    capa_url: String(body.capa_url || ""),
    arquivo_url: String(body.arquivo_url || "")
  };
}

app.post("/api/produtos", proteger, async (req, res) => {
  try {
    const p = validar(req.body);
    if (!p) return res.status(400).json({ erro: "Dados inválidos." });

    const r = await pool.query(`
      INSERT INTO produtos
      (nome,categoria,preco,descricao,capa_url,arquivo_url)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING *
    `, [p.nome,p.categoria,p.preco,p.descricao,p.capa_url,p.arquivo_url]);

    res.status(201).json(r.rows[0]);
  } catch (e) {
    console.error(e);
    res.status(500).json({ erro: "Erro ao cadastrar produto." });
  }
});

app.put("/api/produtos/:id", proteger, async (req, res) => {
  try {
    const p = validar(req.body);
    if (!p) return res.status(400).json({ erro: "Dados inválidos." });

    const r = await pool.query(`
      UPDATE produtos SET
      nome=$1,categoria=$2,preco=$3,descricao=$4,capa_url=$5,arquivo_url=$6
      WHERE id=$7 RETURNING *
    `, [p.nome,p.categoria,p.preco,p.descricao,p.capa_url,p.arquivo_url,req.params.id]);

    if (!r.rowCount) return res.status(404).json({ erro: "Produto não encontrado." });
    res.json(r.rows[0]);
  } catch (e) {
    console.error(e);
    res.status(500).json({ erro: "Erro ao editar produto." });
  }
});

app.delete("/api/produtos/:id", proteger, async (req, res) => {
  try {
    const pedidos = await pool.query(
      "SELECT 1 FROM pedidos WHERE produto_id=$1 LIMIT 1",
      [req.params.id]
    );

    if (pedidos.rowCount) {
      return res.status(409).json({ erro: "Produto possui pedidos e não pode ser excluído." });
    }

    await pool.query("DELETE FROM produtos WHERE id=$1", [req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ erro: "Erro ao excluir produto." });
  }
});

app.post("/api/checkout/:id", async (req, res) => {
  try {
    const token = process.env.MP_ACCESS_TOKEN;
    const site = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || "").replace(/\/$/, "");

    if (!token || !site) {
      return res.status(503).json({ erro: "Pagamento não configurado no servidor." });
    }

    const produto = await pool.query(
      "SELECT id,nome,preco FROM produtos WHERE id=$1",
      [req.params.id]
    );

    if (!produto.rowCount) {
      return res.status(404).json({ erro: "Produto não encontrado." });
    }

    const p = produto.rows[0];
    const referencia = crypto.randomUUID();

    await pool.query(
      "INSERT INTO pedidos (id,produto_id,valor,status) VALUES ($1,$2,$3,'pending')",
      [referencia,p.id,p.preco]
    );

    const resposta = await fetch(
      "https://api.mercadopago.com/checkout/preferences",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          items: [{
            id: String(p.id),
            title: p.nome,
            quantity: 1,
            currency_id: "BRL",
            unit_price: Number(p.preco)
          }],
          external_reference: referencia,
          notification_url: `${site}/api/webhooks/mercadopago`,
          back_urls: {
            success: `${site}/?pedido=${referencia}`,
            pending: `${site}/?pedido=${referencia}`,
            failure: `${site}/?pedido=${referencia}`
          },
          auto_return: "approved"
        })
      }
    );

    const dados = await resposta.json();

    if (!resposta.ok || !dados.init_point) {
      console.error(dados);
      return res.status(502).json({ erro: "Erro ao criar pagamento no Mercado Pago." });
    }

    res.json({ url: dados.init_point, referencia });
  } catch (e) {
    console.error(e);
    res.status(500).json({ erro: "Erro ao iniciar compra." });
  }
});

app.post("/api/webhooks/mercadopago", async (req, res) => {
  res.sendStatus(200);

  try {
    const id = req.query["data.id"] || req.body?.data?.id || req.body?.id;
    if (!id || !process.env.MP_ACCESS_TOKEN) return;

    const resposta = await fetch(
      `https://api.mercadopago.com/v1/payments/${encodeURIComponent(id)}`,
      {
        headers: {
          Authorization: `Bearer ${process.env.MP_ACCESS_TOKEN}`
        }
      }
    );

    const pagamento = await resposta.json();
    if (!resposta.ok || !pagamento.external_reference) return;

    const referencia = pagamento.external_reference;
    const pedido = await pool.query(
      "SELECT valor FROM pedidos WHERE id=$1",
      [referencia]
    );

    if (!pedido.rowCount) return;

    const aprovado =
      pagamento.status === "approved" &&
      Number(pagamento.transaction_amount).toFixed(2) ===
      Number(pedido.rows[0].valor).toFixed(2);

    await pool.query(`
      UPDATE pedidos SET status=$1,mp_payment_id=$2
      WHERE id=$3
    `, [
      aprovado ? "approved" : String(pagamento.status || "pending"),
      String(pagamento.id),
      referencia
    ]);
  } catch (e) {
    console.error("Erro no webhook:", e);
  }
});

app.get("/api/pedido/:ref", async (req, res) => {
  try {
    const r = await pool.query(`
      SELECT pe.status,pr.nome,pr.arquivo_url
      FROM pedidos pe JOIN produtos pr ON pr.id=pe.produto_id
      WHERE pe.id=$1
    `, [req.params.ref]);

    if (!r.rowCount) return res.status(404).json({ erro: "Pedido não encontrado." });

    const p = r.rows[0];

    if (p.status !== "approved") {
      return res.json({ status: p.status, liberado: false });
    }

    res.json({
      status: "approved",
      produto: p.nome,
      liberado: true,
      arquivo_url: p.arquivo_url || null
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ erro: "Erro ao consultar pedido." });
  }
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

iniciarBanco()
  .then(() => {
    app.listen(PORT, "0.0.0.0", () => {
      console.log(`MUNDO DIGITAL rodando na porta ${PORT}`);
    });
  })
  .catch((e) => {
    console.error("Erro ao iniciar banco:", e);
    process.exit(1);
  });
