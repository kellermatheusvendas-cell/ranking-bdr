# Escalize BDR Ranking

Dashboard completo de métricas e ranking para o time de BDRs da Escalize.

## Funcionalidades
- 🏆 Ranking gamificado (diário/semanal/mensal)
- 📊 Registro de métricas diárias com score automático
- 🤖 Coach IA com análise personalizada (usa Claude)
- 📈 Histórico com gráficos
- 👥 Gestão de usuários (admin)
- 🎯 Badges e conquistas por metas batidas

## Sistema de Pontuação
| Ação | Pontos |
|------|--------|
| Ligação | 1 pt |
| Conexão | 2 pts |
| Decisor | 5 pts |
| Reunião | 20 pts |
| Follow-up | 2 pts |
| Disparo | 1 pt |
| Contrato | 50 pts |
| Bônus: 3+ reuniões | +30 pts |
| Bônus: 50+ ligações | +20 pts |
| Bônus: 15+ follow-ups | +30 pts |
| Bônus: 10+ decisores | +40 pts |
| Bônus: C→D ≥ 40% | +50 pts |

## Acesso inicial
- **URL Admin:** http://seu-dominio.com/admin.html
- **Email:** matheus@escalize.com
- **Senha:** Escalize2025!

> ⚠️ Troque a senha do admin após o primeiro acesso!

## Como rodar

### Com Docker (EasyPanel / Coolify)
```bash
docker build -t escalize-bdr .
docker run -p 3000:3000 -v ./data:/app/data -e JWT_SECRET=sua-chave-secreta -e ANTHROPIC_API_KEY=sk-ant-... escalize-bdr
```

### Sem Docker (Node.js local)
```bash
npm install
cp .env.example .env
# Edite o .env com suas configurações
npm start
```

## Variáveis de Ambiente
| Variável | Descrição | Obrigatório |
|----------|-----------|-------------|
| `PORT` | Porta do servidor (padrão: 3000) | Não |
| `JWT_SECRET` | Chave secreta para tokens — **troque em produção!** | Sim |
| `ANTHROPIC_API_KEY` | Chave da API Claude (para coach IA) | Para IA |
| `DB_PATH` | Caminho do banco SQLite (padrão: ./data/escalize.db) | Não |

## Estrutura de arquivos
```
escalize-bdr/
├── server.js       ← API REST (Express + JWT)
├── db.js           ← Setup do banco SQLite
├── package.json
├── Dockerfile
├── .env.example
└── public/
    ├── login.html  ← Tela de login
    ├── bdr.html    ← Painel do BDR
    └── admin.html  ← Painel Admin
```
