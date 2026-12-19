"""Read bounded AgentLane usage JSONL on stdin. No provider credentials or network needed."""
import argparse
import json
import re
import sys
from datetime import datetime
from decimal import Decimal
from importlib.metadata import version
from uuid import UUID

from openai_cost_calculator import Usage, calculate_cost, set_offline_mode

VERSION = "1.3.1"
LIMIT = 100_000
KEYS = {
    "format", "sessionId", "call", "attempt", "task", "startedAt", "elapsedMs",
    "visual", "provider", "usage", "pricing",
}
DIMENSIONS = {
    "input_tokens", "output_tokens", "cached_input_tokens", "reasoning_tokens",
    "cache_write_tokens", "cache_write_1h_tokens",
}


def require(condition):
    if not condition:
        raise ValueError("invalid usage record")


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result)
        result[key] = value
    return result


def counts(value, keys):
    require(isinstance(value, dict) and value.keys() == keys)
    require(all(type(n) is int and 0 <= n <= 100_000_000 for n in value.values()))


def price(row, sessions):
    provider = row["provider"]
    require(provider in ("openai", "anthropic", "custom"))
    require(row.keys() == (KEYS if provider == "custom" else KEYS | {"model"}))
    require(row["format"] == "agentlane-model-usage-1")
    require(row["task"] in ("act", "observe", "agent", "extract"))
    require(type(row["visual"]) is bool)
    require(type(row["attempt"]) is int and 1 <= row["attempt"] <= 2)
    require(type(row["elapsedMs"]) is int and row["elapsedMs"] >= 0)
    sid = row["sessionId"]
    require(type(sid) is str and str(UUID(sid, version=4)) == sid)
    call = row["call"]
    require(type(call) is int and call == sessions.get(sid, 0) + 1 and call <= 100)
    sessions[sid] = call
    at = datetime.strptime(row["startedAt"], "%Y-%m-%dT%H:%M:%S.%f%z")
    if provider != "custom":
        require(re.fullmatch(r"[a-zA-Z0-9._:/-]{1,160}", row["model"]))
    totals, dims = row["usage"], row["pricing"]
    if totals is None:
        require(dims is None)
        return None
    counts(totals, {"inputTokens", "outputTokens", "cachedInputTokens"})
    require(totals["cachedInputTokens"] <= totals["inputTokens"])
    if dims is None:
        return None
    require(provider != "custom" and isinstance(dims, dict))
    tier = dims.pop("serviceTier")
    require(tier in (None, "default", "standard", "priority", "flex"))
    counts(dims, DIMENSIONS)
    require(dims["cached_input_tokens"] == totals["cachedInputTokens"])
    require(dims["output_tokens"] + dims["reasoning_tokens"] == totals["outputTokens"])
    require(not dims["cache_write_1h_tokens"] if provider == "openai" else not dims["reasoning_tokens"])
    usage = Usage(**dims)
    require(usage.total_input_tokens == totals["inputTokens"])
    try:
        cost = calculate_cost(
            provider, row["model"], usage=usage, at=at,
            service_tier="standard" if tier == "default" else tier,
        )
    except ValueError:  # Unknown model, unsupported tier or no local price for this date.
        return None
    require(cost.currency == "USD")
    return cost


def run(stream, calls, verified):
    require(0 <= calls <= LIMIT and (verified is None or verified >= 0))
    require(version("openai-cost-calculator") == VERSION)
    set_offline_mode(True)
    sessions, dates = {}, set()
    subtotal = Decimal("0")
    seen = priced = unknown = assumed = 0
    while line := stream.readline(4097):
        require(len(line) <= 4096 and seen < calls)
        row = json.loads(line.decode("utf-8"), object_pairs_hook=unique)
        require(isinstance(row, dict))
        cost = price(row, sessions)
        seen += 1
        if row["usage"] is None:
            unknown += 1
        if cost is not None:
            priced += 1
            assumed += int(bool(cost.assumptions))
            if cost.verified_at is not None:
                dates.add(cost.verified_at.isoformat())
            subtotal += cost.total
    complete = priced == calls
    return {
        "classification": "offline_catalog_estimate",
        "calculator": VERSION,
        "catalogVerifiedDates": sorted(dates),
        "calls": calls,
        "missingReceipts": calls - seen,
        "unknownUsage": unknown,
        "unpricedUsage": seen - unknown - priced,
        "pricedCalls": priced,
        "callsWithCatalogAssumptions": assumed,
        "pricedSubtotalUSD": format(subtotal, "f"),
        "estimateUSD": format(subtotal, "f") if complete else None,
        "verifiedTasks": verified,
        "estimatePerVerifiedTaskUSD": format(subtotal / verified, "f") if complete and verified else None,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--calls", type=int, required=True, help="Independent count including retries and failures")
    parser.add_argument("--verified", type=int, help="Independently verified successes in this cohort")
    args = parser.parse_args()
    try:
        result = run(sys.stdin.buffer, args.calls, args.verified)
    except (ValueError, TypeError, KeyError, OverflowError, RecursionError, AttributeError):
        sys.exit("Invalid usage stream or incompatible calculator. No estimate produced.")
    print(json.dumps(result, sort_keys=True))
    sys.exit(2 if result["estimateUSD"] is None else 0)
