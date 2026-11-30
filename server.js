
const express = require("express");
const path = require("path");
const { Pool } = require("pg");

const app = express();
const PORT = process.env.PORT || 3000;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL
    ? { rejectUnauthorized: false }
    : false
});

app.use(express.json());
app.use(express.static(__dirname));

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

  console.log("Banco de dados conectado e tabela pronta.");
}

app.get("/api/status", (req, res) => {
  res.json({
    loja: "MUNDO DIGITAL",
    status: "online"
  });
});

app.get("/api/produtos", async (req, res) => {
  try {
    const resultado = await pool.query(
      "SELECT * FROM produtos ORDER BY id DESC"
    );

    res.json(resultado.rows);
  } catch (erro) {
    console.error("Erro ao buscar produtos:", erro);
    res.status(500).json({
      erro: "Erro ao buscar produtos."
    });
  }
});

app.post("/api/produtos", async (req, res) => {
  try {
    const { nome, categoria, preco } = req.body;

    if (
      typeof nome !== "string" ||
      !nome.trim() ||
      typeof categoria !== "string" ||
      !categoria.trim() ||
      !Number.isFinite(Number(preco)) ||
      Number(preco) <= 0
    ) {
      return res.status(400).json({
        erro: "Preencha os dados corretamente."
      });
    }

    const resultado = await pool.query(
      `INSERT INTO produtos (nome, categoria, preco)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [nome.trim(), categoria.trim(), Number(preco)]
    );

    res.status(201).json(resultado.rows[0]);
  } catch (erro) {
    console.error("Erro ao cadastrar produto:", erro);
    res.status(500).json({
      erro: "Erro ao cadastrar produto."
    });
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
  .catch((erro) => {
    console.error("Erro ao conectar ao banco:", erro);
    process.exit(1);
  });
