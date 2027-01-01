"""
カウントの線。ふつうは「1 の時刻 one と 8 カウントの秒 per」の 1 本で動画の終わりまで数えるが、踊りの途中で 4 拍だけ足して
踏み直す（ベーシックを半分多く入れる）と、そこから先は 1 と 5 が入れ替わる。そういう動画は線を区切って持つ。

one を float のまま渡せるように、区切りは float の付録（Ones.parts）にする。区切りを知らない所は最初の線だけを使う
"""


class Ones(float):
    """最初の「1」の時刻。parts = [(ここまで, one, per), ...]（最後は inf まで）"""
    parts = ()


def make(est):
    """countEstimate → (one, per)。parts があれば one は Ones"""
    one, per = est.get("count1Sec"), est.get("period8Sec")
    if one is None or not est.get("parts"):
        return one, per
    o = Ones(one)
    o.parts = tuple((float("inf") if q["to"] is None else q["to"], q["count1Sec"], q["period8Sec"]) for q in est["parts"])
    return o, per


def parts(one, per):
    """[(から, まで, one, per)]"""
    out, a = [], float("-inf")
    for b, o, p in getattr(one, "parts", ()) or ((float("inf"), one, per),):
        out.append((a, b, o, p))
        a = b
    return out


def at(one, per, t):
    """時刻 t で使う (one, per)"""
    return next((o, p) for _, b, o, p in parts(one, per) if t < b)


def clip(segs, a, b):
    """区間のうち a〜b に入る部分"""
    return [(max(x, a), min(y, b)) for x, y in segs if min(y, b) > max(x, a)]


def dump(one, per):
    """JSON に残す形（区切りが無ければ None）"""
    return [{"to": None if b == float("inf") else b, "count1Sec": o, "period8Sec": p} for _, b, o, p in parts(one, per)] if getattr(one, "parts", ()) else None
