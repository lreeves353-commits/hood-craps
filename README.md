# HOOD CRAPS

Multiplayer street craps with GTA 6 / Leonida neon vibes. Two or more players bet Pass or Don't Pass, take turns shooting dice, and try to clean the block.

## Play

```bash
npm install
npm start
```

Open **http://localhost:3847** on each device (same Wi‑Fi works for phones/laptops).

1. One player **Create Table** → share the 4-letter code  
2. Others **Join Table** with that code  
3. Host hits **Start Game**  
4. Everyone bets · shooter rolls · bankrolls move · last one standing wins  

Starting bankroll: **$2,500** · Min bet: **$50**

## Rules (street)

- **Come-out:** 7 or 11 = Pass wins · 2, 3, 12 = Don't Pass wins · else a **point** is set  
- **Point:** hit the point before 7 = Pass · seven-out = Don't Pass  
- Dice rotate after each settled hand  

## Stack

Node + Express + Socket.io · vanilla client
