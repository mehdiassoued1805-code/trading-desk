//+------------------------------------------------------------------+
//| GoldButtons.mq5 - a panel of buttons on a gold chart, for a demo  |
//| account only (the user, Nov 25): BUY or SELL opens many trades at |
//| once, CLOSE ALL closes them. 1.10 (the user, Nov 30): the AUTO    |
//| button lets it press BUY or SELL by itself on the one-minute      |
//| candle and close everything at the Auto exits (inputs, F7). It is |
//| OFF when first attached and remembered; CLOSE ALL turns it off.   |
//| Every trade has an emergency stop kept at the broker, for when    |
//| this PC                                                           |
//| is off, and all of them together may lose MaxLoss of the balance  |
//| at those stops (a gap can lose more). It takes GoldGrid's place   |
//| and uses its number, the only one GoldTrend keeps running beside, |
//| so it opens nothing while GoldGrid is on a chart.                 |
//| 1.20 (the user, Dec 1): a smarter AUTO. In fast when the candle   |
//| moves a little and the last seconds push the same way, with the   |
//| 20-minute trend; out as soon as the move gives back a little from |
//| its best point or stops making new bests, before the candle turns.|
//| A hard stop, a cap on the win, a pause after a loss, a spread     |
//| check, and a daily loss AND a daily win limit. Tested on 53 days  |
//| of the broker's gold quotes (experiment ag): it still lost after  |
//| the spread, less than 1.10 did. Demo only.                        |
//| 1.21 (the user, Dec 1): the stop follows the lot. Each trade may  |
//| lose StopMoney at its stop, so a bigger lot gets a closer stop,   |
//| never wider than StopUsd; a lot that would need a stop closer     |
//| than MinStopUsd (or the broker's minimum) is refused.             |
//| 1.22 (the user, Dec 1): it reads the chart on every timeframe.    |
//| M1, M5, M15, H1 and H4 each vote up or down (last closed candle   |
//| vs its 20 EMA); AUTO buys only when AutoAgree of them point up    |
//| more than down, sells only the other way. The panel shows the     |
//| votes and how often gold actually rose 5 minutes later at that    |
//| score on 53 days of quotes (experiment ah): close to 50% at every |
//| score, so the reading is shown honestly, not as a sure thing.     |
//+------------------------------------------------------------------+
#property copyright   "Trading Desk"
#property version     "1.22"
#property description "Buttons to open many gold trades and close them all, and AUTO to let it trade by itself: in fast on the candle's push, out before it turns. Demo accounts only: it refuses a real one."
#include <Trade/Trade.mqh>

input long   OnlyAccount  = 0; // Your DEMO account number
input double StopUsd      = 10;     // Widest stop of each trade, in $ of the gold price
input double StopMoney    = 10;     // Most money one trade may lose at its stop: a bigger lot gets a closer stop (0: always StopUsd)
input double MinStopUsd   = 1.0;    // Closest stop allowed, in $ of gold: a lot that would need a closer one is refused
input double MaxLoss      = 0.20;   // Most that all trades may lose at their stops (0.20 = 20% of the balance)
input int    MaxPress     = 50;     // Most trades opened by one press
input double AutoCandle   = 0.60;   // AUTO: in when the 1-minute candle has moved this many $ from its open
input double AutoPush     = 0.10;   // AUTO: ...and the last AutoPushSec seconds moved this many $ the same way
input int    AutoPushSec  = 5;      // AUTO: seconds looked back for that push
input bool   AutoTrend    = false;  // AUTO: also only with the 1-minute chart's 20 EMA (1.20's filter)
input int    AutoAgree    = 3;      // AUTO: in only when the timeframes (M1 M5 M15 H1 H4) vote this much the trade's way, net (0: off, 5: all)
input double AutoMaxSpread= 0.40;   // AUTO: no entry when the spread is wider than this many $
input double AutoGiveBack = 0.60;   // AUTO: out when price gives back this many $ from its best point since entry
input int    AutoStall    = 20;     // AUTO: out when ahead but no new best for this many seconds (0: off)
input double AutoStopMove = 2.00;   // AUTO: out when price is this many $ against the entry (the most a trade may lose)
input double AutoCapMove  = 3.00;   // AUTO: out when price is this many $ in favour (the most a trade may win)
input double AutoWinMoney = 30;     // AUTO: also out at this profit of all trades together (account money)
input double AutoLossMoney= 20;     // AUTO: also out at this loss of all trades together (account money)
input int    AutoMinutes  = 5;      // AUTO: out after this many minutes (0: no limit)
input int    AutoCool     = 10;     // AUTO: seconds to wait after a losing round
input double AutoDayLossShare = 0.05; // AUTO: no new trades today after the balance fell this share (0.05 = 5%)
input double AutoDayWin   = 0.05;   // AUTO: no new trades today after the balance rose this share (0.05 = 5%)
input bool   AutoAgain    = true;   // AUTO: in again at once (false: once a candle)
input int    AutoMaxPerDay= 5;      // AUTO: new trades a day at most (your own presses are not limited)
#define MAGIC 20261125             // GoldGrid's number
#define P     "GoldButtons_"

CTrade trade, closer;              // closer does not wait for each answer, so that everything closes together
int    todo = 0, dir = 0;          // trades still to open, and their side
bool   closing = false, autoOn = false;
bool   autoPress = false, todoAuto = false; int autoRoom = 0; // an AUTO press, and how many trades it may still open today
datetime lastBar = 0;              // the candle AUTO last pressed on
double dayBal = 0, today = -1;     // the balance when the day began, for AutoDayLossShare
ulong  lastTry = 0;
string note = "Ready.";
double lotEach = 0, stopEach = 0; // the lot and the stop distance ($ of gold) of the trades being opened

bool IsDemo() { return AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_DEMO; }
bool Mine()   { return PositionGetInteger(POSITION_MAGIC) == MAGIC && PositionGetString(POSITION_SYMBOL) == _Symbol; }
void Note(const string s) { if(s != note) { note = s; Print("Gold Buttons: ", s); } }

// Why nothing may be done here, or "". Asked again before every order.
string Refuse()
{
   if(!IsDemo()) return "This is not a demo account.";
   if(AccountInfoInteger(ACCOUNT_LOGIN) != OnlyAccount) return StringFormat("Wrong account: only %I64d.", OnlyAccount);
   if(StringFind(_Symbol, "XAU") != 0) return "Put it on a gold chart (XAUUSD.ecn).";
   if(!(AutoAgree >= 0 && AutoAgree <= 5 && StopUsd >= 1 && StopUsd <= 100 && StopMoney >= 0 && MinStopUsd > 0 && MinStopUsd <= StopUsd && MaxLoss > 0 && MaxLoss <= 0.5 && MaxPress >= 1 && MaxPress <= 100)) return "One of the inputs is out of range.";
   if(!(AutoCandle >= 0 && AutoPush >= 0 && AutoPushSec >= 1 && AutoPushSec <= 60 && AutoMaxSpread > 0 && AutoGiveBack > 0 && AutoStall >= 0 && AutoStopMove > 0 && AutoStopMove <= StopUsd
        && AutoCapMove > 0 && AutoWinMoney > 0 && AutoLossMoney > 0 && AutoMinutes >= 0 && AutoCool >= 0 && AutoDayLossShare > 0 && AutoDayLossShare <= 0.5 && AutoDayWin > 0 && AutoDayWin <= 1)) return "One of the Auto inputs is out of range.";
   return "";
}
bool Allowed()
{
   if(TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) && MQLInfoInteger(MQL_TRADE_ALLOWED)) return true;
   Note("Algo Trading is OFF: press it (green), then try again.");
   return false;
}
bool GridRunning()
{
   for(long id = ChartFirst(); id >= 0; id = ChartNext(id)) if(StringFind(ChartGetString(id, CHART_EXPERT_NAME), "GoldGrid") == 0) return true;
   return false;
}
// How many more trades fit: what is open and what is added may lose `cap` at their stops.
int Room(const double cap, const double openLoss, const double lossEach) { return lossEach > 0 ? (int)MathMax(0, MathFloor((cap - openLoss) / lossEach + 1e-9)) : 0; }
// How far the stop of one trade goes, in $ of gold: it may lose `money` there (0: always the widest), never wider than `widest`.
double StopFor(const double widest, const double money, const double lot, const double perLot) { return money > 0 && lot > 0 && perLot > 0 ? MathMin(widest, money / (lot * perLot)) : widest; }
bool SelfCheck() { return Room(1851, 0, 10) == 185 && Room(1851, 1850, 10) == 0 && Room(100, 500, 10) == 0 && Room(100, 90, 10) == 1 && Room(100, 0, 0) == 0
   && MathAbs(StopFor(10, 10, 0.01, 100) - 10) < 1e-9 && MathAbs(StopFor(10, 10, 0.10, 100) - 1) < 1e-9 && MathAbs(StopFor(10, 10, 0.50, 100) - 0.2) < 1e-9
   && MathAbs(StopFor(10, 0, 0.10, 100) - 10) < 1e-9 && MathAbs(StopFor(10, 50, 0.01, 100) - 10) < 1e-9; }

// Money per lot for a $1 move in gold.
double PerDollar() { double t = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_SIZE); return t > 0 ? SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_VALUE) / t : 0; }
double StopDist(const double lot) { return StopFor(StopUsd, StopMoney, lot, PerDollar()); }
// The closest stop the broker and the inputs allow now, in $ of gold.
double Closest() { return MathMax(MinStopUsd, SymbolInfoInteger(_Symbol, SYMBOL_TRADE_STOPS_LEVEL) * _Point + (SymbolInfoDouble(_Symbol, SYMBOL_ASK) - SymbolInfoDouble(_Symbol, SYMBOL_BID))); }
// What the open trades lose together if every one hits its stop (a trade without one counts at StopUsd).
double OpenRisk()
{
   double r = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      if(PositionGetTicket(i) == 0 || !Mine()) continue;
      const double sl = PositionGetDouble(POSITION_SL), d = sl > 0 ? MathAbs(PositionGetDouble(POSITION_PRICE_OPEN) - sl) : StopUsd;
      r += d * PerDollar() * PositionGetDouble(POSITION_VOLUME);
   }
   return r;
}
void Totals(int &buys, int &sells, double &lots, double &net, double &profit)
{
   buys = sells = 0; lots = net = profit = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      if(PositionGetTicket(i) == 0 || !Mine()) continue;
      bool buy = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY; double v = PositionGetDouble(POSITION_VOLUME);
      if(buy) buys++; else sells++;
      lots += v; net += buy ? v : -v; profit += PositionGetDouble(POSITION_PROFIT) + PositionGetDouble(POSITION_SWAP);
   }
}

// New trades this robot opened today (the broker's day), by its magic and its order comment ("gold buttons auto": AUTO's trades only).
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
void Press(const int side)
{
   string why = Refuse();
   if(why != "") { Note(why); return; }
   if(!Allowed()) return;
   if(GridRunning()) { Note("Remove GoldGrid from its chart first."); return; }
   if(closing || todo > 0) { Note("Wait, still busy with the last press."); return; }
   double step = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP), each = StringToDouble(ObjectGetString(0, P + "lot", OBJPROP_TEXT));
   int want = (int)StringToInteger(ObjectGetString(0, P + "n", OBJPROP_TEXT));
   if(want < 1 || want > MaxPress) { Note(StringFormat("Trades must be from 1 to %d.", MaxPress)); return; }
   if(step <= 0 || MathAbs(MathRound(each / step) * step - each) > 1e-9 || each < SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN) || each > SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MAX)) { Note("The lot size is not allowed. Try 0.01."); return; }
   int b, s; double lots, net, profit; Totals(b, s, lots, net, profit);
   const double dist = StopDist(each), near = Closest();
   if(dist < near) { Note(StringFormat("Lot %.2f is too big for a $%.0f risk: its stop would be $%.2f away (closest $%.2f). Smaller lot, or raise StopMoney (F7).", each, StopMoney, dist, near)); return; }
   int fit = Room(MaxLoss * AccountInfoDouble(ACCOUNT_BALANCE), OpenRisk(), each * dist * PerDollar());
   if(fit < 1) { Note("Risk limit reached: close some, or use a smaller lot."); return; }
   lotEach = NormalizeDouble(each, 8); stopEach = dist; dir = side; todo = MathMin(want, fit);
   todoAuto = autoPress; if(autoPress) todo = MathMin(todo, autoRoom);
   Note(todo < want ? StringFormat("Risk limit: only %d of %d fit.", todo, want) : StringFormat("Opening %d, stop $%.2f away...", todo, dist));
}
// A few at a time, so that CLOSE ALL is heard in between.
void OpenSome()
{
   for(int k = 0; k < 5 && todo > 0; k++)
   {
      string why = Refuse();
      if(why != "") { todo = 0; Note(why); return; }
      if(!Allowed()) { todo = 0; return; }
      double px = SymbolInfoDouble(_Symbol, dir > 0 ? SYMBOL_ASK : SYMBOL_BID), sl = NormalizeDouble(px - dir * stopEach, _Digits);
      bool ok = px > 0 && (dir > 0 ? trade.Buy(lotEach, _Symbol, 0, sl, 0, todoAuto ? "gold buttons auto" : "gold buttons demo") : trade.Sell(lotEach, _Symbol, 0, sl, 0, todoAuto ? "gold buttons auto" : "gold buttons demo"));
      if(!ok || trade.ResultRetcode() != TRADE_RETCODE_DONE) { todo = 0; Note("Order refused: " + trade.ResultRetcodeDescription()); return; }
      todo--;
   }
   if(todo == 0) Note("Opened.");
}
// Tried again each second until none is left.
void CloseSome(const int open)
{
   if(open == 0) { closing = false; Note("All closed."); return; }
   if(GetTickCount64() - lastTry < 1000) return;
   if(Refuse() != "") { closing = false; Note(Refuse()); return; }
   if(!Allowed()) { closing = false; return; }
   if(lastTry > 0) Note("Some are still open, trying again...");
   lastTry = GetTickCount64();
   for(int i = PositionsTotal() - 1; i >= 0; i--) { ulong t = PositionGetTicket(i); if(t > 0 && Mine()) closer.PositionClose(t); }
}

// --- AUTO: presses BUY or SELL itself, with the panel's Trades and Lot each, and closes everything at its exits ---
string K(const string name) { return StringFormat("GoldButtons_%I64d_%s", AccountInfoInteger(ACCOUNT_LOGIN), name); }
void SaveAuto() { GlobalVariableSet(K("auto"), autoOn ? 1 : 0); GlobalVariableSet(K("day"), today); GlobalVariableSet(K("dayBal"), dayBal); GlobalVariablesFlush(); }
void SetAuto(const bool on)
{
   autoOn = on; SaveAuto();
   ObjectSetString(0, P + "auto", OBJPROP_TEXT, on ? "AUTO: ON  (settings: F7)" : "AUTO: OFF");
   ObjectSetInteger(0, P + "auto", OBJPROP_BGCOLOR, on ? C'0,140,90' : C'90,96,110'); ObjectSetInteger(0, P + "auto", OBJPROP_BORDER_COLOR, on ? C'0,140,90' : C'90,96,110');
   ObjectSetInteger(0, P + "auto", OBJPROP_STATE, false);
}
datetime Oldest()
{
   datetime t = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--) if(PositionGetTicket(i) > 0 && Mine() && (t == 0 || (datetime)PositionGetInteger(POSITION_TIME) < t)) t = (datetime)PositionGetInteger(POSITION_TIME);
   return t;
}
// The bid of the last minute, sampled by the timer, for the "push" of the last seconds.
#define RING 400
double ringBid[RING]; ulong ringAt[RING]; int ringN = 0;
void Sample(const double bid) { ringBid[ringN % RING] = bid; ringAt[ringN % RING] = GetTickCount64(); ringN++; }
double BidAgo(const int sec)
{
   const ulong now = GetTickCount64(); double b = 0;
   for(int k = 1; k <= MathMin(ringN, RING); k++) { int i = (ringN - k) % RING; if(now - ringAt[i] > (ulong)sec * 1000) return b > 0 ? b : ringBid[i]; b = ringBid[i]; }
   return 0; // not enough history yet
}
// Volume-weighted entry price of AUTO's trades, so the moves below are in $ of gold.
double AvgPrice()
{
   double v = 0, pv = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--) if(PositionGetTicket(i) > 0 && Mine()) { v += PositionGetDouble(POSITION_VOLUME); pv += PositionGetDouble(POSITION_VOLUME) * PositionGetDouble(POSITION_PRICE_OPEN); }
   return v > 0 ? pv / v : 0;
}
int TrendSide()
{
   static int h = INVALID_HANDLE;
   if(h == INVALID_HANDLE) h = iMA(_Symbol, PERIOD_M1, 20, 0, MODE_EMA, PRICE_CLOSE);
   double e[1];
   if(h == INVALID_HANDLE || CopyBuffer(h, 0, 1, 1, e) != 1) return 0;
   const double c = iClose(_Symbol, PERIOD_M1, 1);
   return c > e[0] ? 1 : c < e[0] ? -1 : 0;
}
// --- reading the chart on every timeframe ---
const ENUM_TIMEFRAMES TF[5] = { PERIOD_M1, PERIOD_M5, PERIOD_M15, PERIOD_H1, PERIOD_H4 };
const string TFN[5] = { "M1", "M5", "M15", "H1", "H4" };
// How often gold was higher 5 minutes later at each score -5..+5 (experiment ah, 53 days of XAUUSD.ecn, 85,873 minutes).
// Even scores (a timeframe flat) were too rare to measure: they take their neighbours' average.
const double UP5[11] = { 0.488, 0.489, 0.490, 0.484, 0.477, 0.476, 0.475, 0.487, 0.499, 0.479, 0.458 };
int hTF[5] = { INVALID_HANDLE, INVALID_HANDLE, INVALID_HANDLE, INVALID_HANDLE, INVALID_HANDLE };
// +1 when the last closed candle is above a rising 20 EMA, -1 below a falling one, else 0; 0 when the data is not there yet.
int Vote(const int k)
{
   if(hTF[k] == INVALID_HANDLE) hTF[k] = iMA(_Symbol, TF[k], 20, 0, MODE_EMA, PRICE_CLOSE);
   double e[2];
   if(hTF[k] == INVALID_HANDLE || CopyBuffer(hTF[k], 0, 1, 2, e) != 2) return 0; // e[0] the candle before, e[1] the last closed one
   const double c = iClose(_Symbol, TF[k], 1);
   return c > e[1] && e[1] > e[0] ? 1 : c < e[1] && e[1] < e[0] ? -1 : 0;
}
int Score() { int s = 0; for(int k = 0; k < 5; k++) s += Vote(k); return s; }
string Reading()
{
   string r = ""; int s = 0;
   for(int k = 0; k < 5; k++) { const int v = Vote(k); s += v; r += TFN[k] + (v > 0 ? "+ " : v < 0 ? "- " : "= "); }
   return StringFormat("%sscore %+d: up next 5 min %.0f%%", r, s, 100 * UP5[s + 5]);
}

// Why the round should end now, or "". `gain` and `peak` are $ of gold in the trades' favour; `stall` seconds since the last new best.
string ExitWhy(const double gain, const double peak, const long stall, const long age, const double profit)
{
   if(gain <= -AutoStopMove || profit <= -AutoLossMoney) return "AUTO: loss limit, closing all.";
   if(gain >= AutoCapMove || profit >= AutoWinMoney) return "AUTO: win cap reached, closing all.";
   if(gain <= peak - AutoGiveBack) return peak > 0 ? "AUTO: it gave back from its best, closing before it turns." : "AUTO: it went the wrong way, closing.";
   if(AutoStall > 0 && peak > 0 && stall >= AutoStall) return "AUTO: the push stalled, closing.";
   if(AutoMinutes > 0 && age >= AutoMinutes * 60) return "AUTO: time is up, closing all.";
   return "";
}
// The exits, tried on made-up moves sized from the inputs, before AUTO may run.
bool ExitCheck()
{
   const double x = MathMin(AutoGiveBack, MathMin(AutoStopMove, AutoCapMove)) / 4;
   return ExitWhy(-AutoStopMove, 0, 0, 0, 0) != "" && ExitWhy(AutoCapMove, AutoCapMove, 0, 0, 0) != "" && ExitWhy(x, 2 * x + AutoGiveBack, 0, 0, 0) != ""
       && ExitWhy(x, x, 0, 0, 0) == "" && (AutoStall == 0 || ExitWhy(x, x, AutoStall, 0, 0) != "") && ExitWhy(0, 0, 0, 0, -AutoLossMoney) != "" && ExitWhy(0, 0, 0, 0, AutoWinMoney) != "";
}
double best = 0, lastRound = 0; datetime peakAt = 0, coolUntil = 0; bool inRound = false; // the round now: its best move, and the money it closed at
void Auto(const int open, const double net, const double profit)
{
   const double d = MathFloor((double)TimeCurrent() / 86400);
   if(d != today) { today = d; dayBal = AccountInfoDouble(ACCOUNT_BALANCE); SaveAuto(); }
   const double bid = SymbolInfoDouble(_Symbol, SYMBOL_BID), ask = SymbolInfoDouble(_Symbol, SYMBOL_ASK);
   if(bid > 0) Sample(bid);
   if(open == 0 && inRound && !closing) { inRound = false; if(lastRound < 0) coolUntil = TimeCurrent() + AutoCool; }
   if(!autoOn || closing || todo > 0) return;
   const double o = iOpen(_Symbol, PERIOD_M1, 0), move = bid - o;
   if(open > 0)
   {
      const int side = net > 0 ? 1 : net < 0 ? -1 : 0; const double px = AvgPrice();
      if(side == 0 || px <= 0) return;
      const double gain = side * ((side > 0 ? bid : ask) - px);
      if(!inRound) { inRound = true; lastRound = 0; best = gain; peakAt = TimeCurrent(); }
      if(gain > best) { best = gain; peakAt = TimeCurrent(); }
      string why = ExitWhy(gain, best, (long)(TimeCurrent() - peakAt), (long)(TimeCurrent() - Oldest()), profit);
      if(why != "") { lastRound = profit; closing = true; lastTry = 0; Note(why + StringFormat(" (%+.2f$ move, best %+.2f$)", gain, best)); CloseSome(open); }
      return;
   }
   const double bal = AccountInfoDouble(ACCOUNT_BALANCE);
   if(bal <= dayBal * (1 - AutoDayLossShare)) { Note("AUTO: daily loss limit reached, no new trades until tomorrow."); return; }
   if(bal >= dayBal * (1 + AutoDayWin)) { Note("AUTO: daily win limit reached, done for today."); return; }
   if(TimeCurrent() < coolUntil) { Note("AUTO: short pause after a losing round."); return; }
   const datetime bar = iTime(_Symbol, PERIOD_M1, 0);
   if(bar <= 0 || o <= 0 || (!AutoAgain && bar == lastBar) || MathAbs(move) < AutoCandle || move == 0) return;
   const int way = move > 0 ? 1 : -1; const double ago = BidAgo(AutoPushSec);
   if(ask - bid > AutoMaxSpread) { Note("AUTO: spread too wide, waiting."); return; }
   if(ago <= 0 || way * (bid - ago) < AutoPush) return;                // the last seconds must push the same way
   if(AutoTrend && TrendSide() != way) return;                          // and the 20-minute trend must agree
   if(AutoAgree > 0 && way * Score() < AutoAgree) return;               // and most timeframes must point that way
   autoRoom = AutoMaxPerDay - TodayEntries("gold buttons auto");
   if(autoRoom <= 0) { Note(StringFormat("AUTO: daily limit of %d trades reached, none more until tomorrow.", AutoMaxPerDay)); return; }
   lastBar = bar; autoPress = true; Press(way); autoPress = false;
}

// --- the panel ---
int Px(const int v) { return (int)MathRound(v * TerminalInfoInteger(TERMINAL_SCREEN_DPI) / 96.0); }
void Make(const string name, const ENUM_OBJECT type, const int x, const int y, const int w, const int h, const string text, const color bg, const color fg, const int size)
{
   string o = P + name;
   ObjectCreate(0, o, type, 0, 0, 0);
   ObjectSetInteger(0, o, OBJPROP_CORNER, CORNER_LEFT_UPPER); ObjectSetInteger(0, o, OBJPROP_SELECTABLE, false); ObjectSetInteger(0, o, OBJPROP_HIDDEN, true);
   ObjectSetInteger(0, o, OBJPROP_XDISTANCE, Px(x)); ObjectSetInteger(0, o, OBJPROP_YDISTANCE, Px(y));
   ObjectSetInteger(0, o, OBJPROP_COLOR, fg);
   if(type != OBJ_LABEL) { ObjectSetInteger(0, o, OBJPROP_XSIZE, Px(w)); ObjectSetInteger(0, o, OBJPROP_YSIZE, Px(h)); ObjectSetInteger(0, o, OBJPROP_BGCOLOR, bg); ObjectSetInteger(0, o, OBJPROP_BORDER_COLOR, bg); }
   if(type == OBJ_RECTANGLE_LABEL) { ObjectSetInteger(0, o, OBJPROP_BORDER_TYPE, BORDER_FLAT); return; }
   ObjectSetString(0, o, OBJPROP_FONT, "Segoe UI"); ObjectSetInteger(0, o, OBJPROP_FONTSIZE, size); ObjectSetString(0, o, OBJPROP_TEXT, text);
   if(type == OBJ_EDIT) ObjectSetInteger(0, o, OBJPROP_ALIGN, ALIGN_CENTER);
}
void Text(const string name, const string s, const color c = clrWhite) { ObjectSetString(0, P + name, OBJPROP_TEXT, s == "" ? " " : s); ObjectSetInteger(0, P + name, OBJPROP_COLOR, c); }
void Build()
{
   color dark = C'28,32,40', field = C'60,66,78', green = C'0,140,90', red = C'200,55,60', orange = C'215,125,0';
   Make("bg", OBJ_RECTANGLE_LABEL, 10, 25, 330, 362, "", dark, dark, 0);
   Make("title", OBJ_LABEL, 22, 32, 0, 0, "GOLD BUTTONS - DEMO", dark, clrWhite, 11);
   Make("l1", OBJ_LABEL, 22, 64, 0, 0, "Trades", dark, clrSilver, 10);  Make("n", OBJ_EDIT, 80, 60, 70, 28, "10", field, clrWhite, 11);
   Make("l2", OBJ_LABEL, 172, 64, 0, 0, "Lot each", dark, clrSilver, 10); Make("lot", OBJ_EDIT, 248, 60, 80, 28, "0.01", field, clrWhite, 11);
   Make("buy", OBJ_BUTTON, 22, 98, 148, 44, "BUY", green, clrWhite, 13);
   Make("sell", OBJ_BUTTON, 180, 98, 148, 44, "SELL", red, clrWhite, 13);
   Make("close", OBJ_BUTTON, 22, 150, 306, 50, "CLOSE ALL", orange, clrWhite, 14);
   Make("auto", OBJ_BUTTON, 22, 208, 306, 40, "AUTO: OFF", field, clrWhite, 12);
   Make("a", OBJ_LABEL, 22, 258, 0, 0, " ", dark, clrWhite, 10);
   Make("b", OBJ_LABEL, 22, 280, 0, 0, " ", dark, clrWhite, 12);
   Make("c", OBJ_LABEL, 22, 308, 0, 0, " ", dark, clrSilver, 9);
   Make("d", OBJ_LABEL, 22, 334, 0, 0, " ", dark, clrGold, 9);
   Make("e", OBJ_LABEL, 22, 358, 0, 0, " ", dark, clrSilver, 9);
   SetAuto(autoOn);
}
void Show(const int buys, const int sells, const double lots, const double net, const double profit)
{
   Text("a", StringFormat("Open: %d  (%d buys, %d sells)", buys + sells, buys, sells));
   Text("b", StringFormat("Profit now: %s$%.2f", profit < 0 ? "-" : "+", MathAbs(profit)), profit < 0 ? C'255,120,120' : C'90,220,150');
   const double each = StringToDouble(ObjectGetString(0, P + "lot", OBJPROP_TEXT));
   Text("c", StringFormat("Lot %.2f: stop $%.2f away (-$%.0f each). At all stops: -$%.0f", each, StopDist(each), each * StopDist(each) * PerDollar(), OpenRisk()), clrSilver);
   Text("d", note, clrGold);
   const int sc = Score(); Text("e", Reading(), sc >= AutoAgree && AutoAgree > 0 ? C'90,220,150' : sc <= -AutoAgree && AutoAgree > 0 ? C'255,120,120' : clrSilver);
   ChartRedraw();
}

int OnInit()
{
   string why = Refuse();
   if(why == "" && !(SelfCheck() && ExitCheck())) why = "Self-check failed.";
   if(why != "") { Alert("Gold Buttons: ", why); Comment("Gold Buttons stopped: ", why); return INIT_FAILED; }
   trade.SetExpertMagicNumber(MAGIC);  trade.SetTypeFillingBySymbol(_Symbol);  trade.SetDeviationInPoints(50);
   closer.SetExpertMagicNumber(MAGIC); closer.SetTypeFillingBySymbol(_Symbol); closer.SetDeviationInPoints(200); closer.SetAsyncMode(true);
   todo = 0; Comment("");
   autoOn = GlobalVariableCheck(K("auto")) && GlobalVariableGet(K("auto")) > 0; // OFF until the button is pressed once
   if(GlobalVariableCheck(K("day"))) { today = GlobalVariableGet(K("day")); dayBal = GlobalVariableGet(K("dayBal")); } // else a restart forgets the daily limit
   Build();
   Print("Gold Buttons 1.22 started on ", _Symbol, ", self-check passed, AUTO ", autoOn ? "ON" : "OFF");
   if(!EventSetMillisecondTimer(200)) return INIT_FAILED;
   return INIT_SUCCEEDED;
}
void OnDeinit(const int reason) { EventKillTimer(); ObjectsDeleteAll(0, P); if(reason != REASON_INITFAILED) Comment(""); }
void OnTimer()
{
   if(!IsDemo()) { ExpertRemove(); return; }
   int b, s; double lots, net, profit;
   if(todo > 0) OpenSome();
   Totals(b, s, lots, net, profit);
   if(closing) CloseSome(b + s);
   Auto(b + s, net, profit);
   Show(b, s, lots, net, profit);
}
void OnChartEvent(const int id, const long &lparam, const double &dparam, const string &sparam)
{
   if(id != CHARTEVENT_OBJECT_CLICK || StringFind(sparam, P) != 0) return;
   if(sparam == P + "buy" || sparam == P + "sell" || sparam == P + "close") ObjectSetInteger(0, sparam, OBJPROP_STATE, false);
   if(sparam == P + "auto")
   {
      string why = Refuse();
      if(!autoOn && why != "") { SetAuto(false); Note(why); return; }
      SetAuto(!autoOn); Note(autoOn ? "AUTO ON: it trades by itself. Settings: F7." : "AUTO OFF: it opens nothing by itself.");
   }
   if(sparam == P + "buy") Press(1);
   if(sparam == P + "sell") Press(-1);
   if(sparam == P + "close") { todo = 0; closing = true; if(autoOn) SetAuto(false); lastTry = 0; Note("Closing..."); int b, s; double l, n, p; Totals(b, s, l, n, p); CloseSome(b + s); } // AUTO off, else it opens again at once
}
//+------------------------------------------------------------------+
