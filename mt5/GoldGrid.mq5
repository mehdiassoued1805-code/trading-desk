//+------------------------------------------------------------------+
//| GoldGrid.mq5 - the TikTok gold robot on one-minute candles, both  |
//| ways (the user, Nov 24), for a demo account only: a candle that is|
//| blue buys the whole round at once, a red one sells it; out at a   |
//| small profit, a small stop, or when the candle turns against it,  |
//| and in again at once. Slightly bigger rounds after profit. A time |
//| limit and a daily loss limit stay on.                             |
//| It plays with StartMoney of the account; a try ends at Goal times |
//| its start, or with half of it lost, and the next one begins. The  |
//| replay of such quick trades (experiment r) lost about 1% a trade  |
//| and lost every day of 53: it is here to watch, not to earn. It    |
//| refuses a real account, any account but OnlyAccount, and one      |
//| where something else is trading.                                  |
//| Its first version (no stop, all the money) is in lib/gridbook.js. |
//| 1.81: the AUTO button moved to GoldButtons (the user, Nov 30).   |
//+------------------------------------------------------------------+
#property copyright   "Trading Desk"
#property version     "1.81"
#property description "The gold robot on one-minute candles, buys and sells. Demo accounts only: it refuses a real one."
#include <Trade/Trade.mqh>

input long   OnlyAccount = 0; // Your DEMO account number
input double StartMoney  = 1000;   // Money of each try, out of the demo balance
input double MinBody     = 0.30;   // The candle must have moved this many $ to count as blue or red
input double TurnUsd     = 1.00;   // Close when the candle turns this many $ against the trades
input double TakeProfit  = 0.01;   // Close in profit at this share of the money (0.01 = 1%, 0: let it run)
input double StopLoss    = 0.05;   // Close in loss at this share of the money (0.05 = 5%)
input int    MaxMinutes  = 5;      // Close the round after this many minutes (0: no limit)
input double DayLoss     = 0.30;   // No new round today after losing this share (0.30 = 30%)
input double WipeUsd     = 30;     // Size: a move of this many $ with every trade open is all the money
input double Grow        = 1.5;    // Bigger trades after profit: the profit counts this many times in the size
input int    Buys        = 8;      // Trades in one round, at most
input double Goal        = 10;     // A try ends at this many times its start
input bool   Spam        = true;   // In again at once (false: one round a candle)
input int    MaxPerDay   = 5;      // New trades a day at most (a round opens only what is left)
#define MAGIC 20261125             // not the desk's alerts (20261123) or trend test (20261124)
#define TREND 20261126             // GoldTrend, which may run beside it

CTrade   trade;
int      left = -1;                // trades left to open in this round; -1: no round yet
int      dir = 0;                  // 1 a buying round, -1 a selling round
datetime lastBar = 0;              // the candle the robot last traded: one round a candle
double   per = 0, best = 0;
bool     closing = false, inRound = false, fresh = false;
double   base = 0, tries = 0, wins = 0, paidOut = 0, rounds = 0, good = 0, roundMoney = 0; // kept in the terminal (global variables)
double   day = 0, dayMoney = 0;
string   note = "", said = "";

bool IsDemo() { return AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_DEMO; }
bool Mine()   { return PositionGetInteger(POSITION_MAGIC) == MAGIC && PositionGetString(POSITION_SYMBOL) == _Symbol; }

// Why the robot must not trade here, or "" when it may. Asked again before every action.
string Refuse()
{
   if(!IsDemo()) return "This is not a demo account. The robot only runs on demo accounts.";
   if(AccountInfoInteger(ACCOUNT_LOGIN) != OnlyAccount) return StringFormat("This is account %I64d, not the one in OnlyAccount (%I64d).", AccountInfoInteger(ACCOUNT_LOGIN), OnlyAccount);
   if(StringFind(_Symbol, "XAU") < 0 && StringFind(_Symbol, "GOLD") < 0) return "Put the robot on the gold chart (XAUUSD).";
   if(StartMoney <= 0 || Goal <= 1 || WipeUsd <= 0 || Buys < 1 || TakeProfit < 0 || TurnUsd <= 0 || Grow < 1 || StopLoss <= 0 || MaxMinutes < 0 || DayLoss <= 0 || MinBody < 0) return "One of the inputs is out of range.";
   for(int i = PositionsTotal() - 1; i >= 0; i--)
      if(PositionGetTicket(i) > 0 && !Mine() && PositionGetInteger(POSITION_MAGIC) != TREND) return "Something else is trading on this account. Use an account of its own.";
   return "";
}

string K(const string name) { return StringFormat("GoldGrid6_%I64d_%s", AccountInfoInteger(ACCOUNT_LOGIN), name); }
void Save()
{
   GlobalVariableSet(K("base"), base); GlobalVariableSet(K("start"), StartMoney); GlobalVariableSet(K("tries"), tries); GlobalVariableSet(K("wins"), wins); GlobalVariableSet(K("out"), paidOut);
   GlobalVariableSet(K("rounds"), rounds); GlobalVariableSet(K("good"), good); GlobalVariableSet(K("day"), day); GlobalVariableSet(K("dayMoney"), dayMoney); GlobalVariableSet(K("roundMoney"), roundMoney);
   GlobalVariablesFlush(); // else a PC restart forgets the daily limit
}
void NewTry() { base = AccountInfoDouble(ACCOUNT_BALANCE); tries++; best = StartMoney; day = 0; Save(); }
double Money() { return StartMoney + AccountInfoDouble(ACCOUNT_BALANCE) - base; }

int OnInit()
{
   string why = Refuse();
   if(why != "") { Alert("Gold Grid: ", why); Comment("Gold Grid stopped: ", why); return INIT_FAILED; }
   trade.SetExpertMagicNumber(MAGIC);
   trade.SetTypeFillingBySymbol(_Symbol);
   trade.SetDeviationInPoints(50);
   tries = wins = paidOut = rounds = good = day = dayMoney = 0; best = StartMoney; left = -1; closing = inRound = fresh = false;
   if(GlobalVariableCheck(K("base")) && (Count() > 0 || GlobalVariableGet(K("start")) == StartMoney))
   {
      base = GlobalVariableGet(K("base")); tries = GlobalVariableGet(K("tries")); wins = GlobalVariableGet(K("wins")); paidOut = GlobalVariableGet(K("out"));
      rounds = GlobalVariableGet(K("rounds")); good = GlobalVariableGet(K("good")); day = GlobalVariableGet(K("day")); dayMoney = GlobalVariableGet(K("dayMoney")); roundMoney = GlobalVariableGet(K("roundMoney"));
      if(Count() > 0) { left = 0; inRound = true; } // restarted in the middle of a round: no more buys, only the close
   }
   else fresh = true; // the first time with these rules: an old round is closed first, then the first try starts
   EventSetTimer(1);
   return INIT_SUCCEEDED;
}
void OnDeinit(const int reason) { EventKillTimer(); if(reason != REASON_INITFAILED) Comment(""); }
void OnTick()  { Step(); }
void OnTimer() { Step(); }

int Count()
{
   int n = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--) if(PositionGetTicket(i) > 0 && Mine()) n++;
   return n;
}
double Floating()
{
   double p = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--) if(PositionGetTicket(i) > 0 && Mine()) p += PositionGetDouble(POSITION_PROFIT) + PositionGetDouble(POSITION_SWAP);
   return p;
}
// The candle being drawn now: 1 blue (up), -1 red (down), 0 neither yet.
int Signal()
{
   double o = iOpen(_Symbol, PERIOD_M1, 0), body = SymbolInfoDouble(_Symbol, SYMBOL_BID) - o;
   if(o <= 0 || body == 0 || MathAbs(body) < MinBody) return 0;
   return body > 0 ? 1 : -1;
}
// The side of the open round: 1 bought, -1 sold, 0 none.
int Side()
{
   for(int i = PositionsTotal() - 1; i >= 0; i--) if(PositionGetTicket(i) > 0 && Mine()) return PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? 1 : -1;
   return 0;
}
// The candle being drawn has turned against the round: down for buys, up for sells.
bool Turned()
{
   double o = iOpen(_Symbol, PERIOD_M1, 0);
   return o > 0 && Side() * (SymbolInfoDouble(_Symbol, SYMBOL_BID) - o) <= -TurnUsd;
}
datetime Opened()
{
   datetime t = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--) if(PositionGetTicket(i) > 0 && Mine() && (t == 0 || (datetime)PositionGetInteger(POSITION_TIME) < t)) t = (datetime)PositionGetInteger(POSITION_TIME);
   return t;
}
void CloseAll()
{
   if(!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED)) { note = "Algo Trading is off, so the robot CANNOT close its open trades. Press the button, or close them yourself."; return; }
   for(int i = PositionsTotal() - 1; i >= 0; i--) { ulong t = PositionGetTicket(i); if(t > 0 && Mine()) trade.PositionClose(t); }
}
// Sizes a new round: with every trade open, a WipeUsd move in gold is all the money, and profit counts Grow times.
void Plan(const double money)
{
   double perDollar = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_VALUE) / SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_SIZE); // account money per lot for a $1 move
   double minLot = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN), step = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP), maxLot = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MAX);
   double sized = money > StartMoney ? StartMoney + Grow * (money - StartMoney) : money, total = perDollar > 0 ? sized / (WipeUsd * perDollar) : 0;
   per = NormalizeDouble(MathMin(maxLot, MathMax(minLot, MathFloor(total / Buys / step + 1e-9) * step)), 8);
   left = (int)MathMax(1, MathMin(Buys, MathFloor(total / per + 1e-9)));
   roundMoney = money;
   Save();
}

void Say() { if(note != said) { said = note; if(note != "") { Print("Gold Grid: ", note); Comment("Gold Grid: ", note); } } } // once each time it changes

void Step()
{
   string why = Refuse();
   if(why != "") { Comment("Gold Grid stopped: ", why); if(!IsDemo()) ExpertRemove(); return; }
   int n = Count();
   if(fresh) { if(n > 0) { CloseAll(); return; } fresh = false; NewTry(); }
   double open = Floating(), money = Money(), today = MathFloor((double)TimeCurrent() / 86400);
   best = MathMax(best, money + open);
   if(n > 0) inRound = true;
   if(n == 0 && inRound) // the round is over: closed by the robot, or by the broker
   {
      inRound = closing = false; left = -1; rounds++;
      if(money > roundMoney) good++;
      bool done = money >= StartMoney * Goal;
      if(done || money <= StartMoney * 0.5)
      {
         PrintFormat("Gold Grid: try %.0f %s at %.2f, best %.2f", tries, done ? "WON" : "ended, half lost,", money, best);
         if(done) { wins++; } paidOut += MathMax(0, money);
         NewTry(); money = Money();
      }
      Save();
   }
   if(closing) { CloseAll(); Say(); return; } // a close that failed is tried again before anything else
   if(day != today) { day = today; dayMoney = money; Save(); }
   if(n > 0 && (Turned() || (TakeProfit > 0 && open >= TakeProfit * money) || open <= -StopLoss * money || (MaxMinutes > 0 && TimeCurrent() - Opened() >= MaxMinutes * 60))) { closing = true; CloseAll(); return; }
   if(n == 0 && money <= dayMoney * (1 - DayLoss)) note = "Daily loss limit reached: no new round until tomorrow.";
   else if(n == 0)
   {
      datetime bar = iTime(_Symbol, PERIOD_M1, 0);
      if(bar > 0 && (Spam || bar != lastBar)) { dir = Signal(); if(dir != 0) { lastBar = bar; note = ""; Plan(money); Open(); } } // as soon as the candle has a color
   }
   Say();
   Comment(StringFormat("Gold Grid  (DEMO, account %I64d)   settings: F7\nTry %.0f:  money %.2f   with open trades %.2f   best %.2f\nOpen trades %d   open profit %.2f   out at +%.2f, -%.2f, or when the candle turns %.2f $ against it\nRounds %.0f, won %.0f (%.0f%%)   today %.2f\nFinished tries %.0f:  put in %.2f, taken out %.2f, won %.0f\n%s",
      AccountInfoInteger(ACCOUNT_LOGIN), tries, money, money + open, best, n, open, TakeProfit * money, StopLoss * money, TurnUsd, rounds, good, rounds > 0 ? 100 * good / rounds : 0, money + open - dayMoney, tries - 1, (tries - 1) * StartMoney, paidOut, wins, note));
}
// New trades this robot opened today (the broker's day), by its magic and its order comment ("gold grid").
// The user's cap of Dec 4, 2026: at most MaxPerDay new trades a day.
int TodayEntries(const string tag)
{
   datetime now = TimeCurrent(), day0 = now - now % 86400; int n = 0;
   if(!HistorySelect(day0, now + 86400)) return 0;
   for(int i = 0; i < HistoryDealsTotal(); i++)
   {
      ulong t = HistoryDealGetTicket(i);
      if(HistoryDealGetInteger(t, DEAL_ENTRY) == DEAL_ENTRY_IN && HistoryDealGetInteger(t, DEAL_MAGIC) == MAGIC && StringFind(HistoryDealGetString(t, DEAL_COMMENT), tag) >= 0) n++;
   }
   return n;
}
// The whole round at once, in the direction of the candle.
void Open()
{
   int room = MaxPerDay - TodayEntries("gold grid");
   if(room <= 0) { note = StringFormat("Daily limit: %d trades opened today, no new round until tomorrow.", MaxPerDay); left = -1; return; }
   left = MathMin(left, room);
   if(!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED)) { note = "Press the Algo Trading button in the toolbar (green) to let it trade."; left = -1; return; }
   if(!MQLInfoInteger(MQL_TRADE_ALLOWED)) { note = "Press F7, Common tab, tick Allow Algo Trading, OK."; left = -1; return; }
   int opened = 0;
   while(left > 0)
   {
      double margin = 0, price = SymbolInfoDouble(_Symbol, dir > 0 ? SYMBOL_ASK : SYMBOL_BID);
      if(!OrderCalcMargin(dir > 0 ? ORDER_TYPE_BUY : ORDER_TYPE_SELL, _Symbol, per, price, margin) || margin > AccountInfoDouble(ACCOUNT_MARGIN_FREE)) { note = "The broker allows no more trades this round."; break; }
      bool ok = dir > 0 ? trade.Buy(per, _Symbol, 0, 0, 0, "gold grid demo") : trade.Sell(per, _Symbol, 0, 0, 0, "gold grid demo");
      if(!ok || trade.ResultRetcode() != TRADE_RETCODE_DONE) { note = "Order refused: " + trade.ResultRetcodeDescription(); break; }
      opened++; left--;
   }
   left = opened > 0 ? 0 : -1; // never a late addition to a round
}
//+------------------------------------------------------------------+
