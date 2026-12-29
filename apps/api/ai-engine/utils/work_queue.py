"""Redis lease protocol shared with the Node optimizer worker."""
import json
from uuid import uuid4

from utils.cache import get_redis

QUEUE = "optimizer:offline-training:queue:v2"
CLAIMS = "optimizer:offline-training:claims:v1"
DEADLINES = "optimizer:offline-training:deadlines:v1"
DEAD = "optimizer:offline-training:dead:v1"
VISIBILITY_MS = 300000
MAX_ATTEMPTS = 3
DEAD_LIMIT = 1000
KEYS = (QUEUE, CLAIMS, DEADLINES, DEAD)
CLOCK = """
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
"""
RECOVER = CLOCK + """
local ids = redis.call('ZRANGEBYSCORE', KEYS[3], '-inf', now, 'LIMIT', 0, 200)
for _, id in ipairs(ids) do
  local raw = redis.call('HGET', KEYS[2], id)
  if raw then
    local ok, value = pcall(cjson.decode, raw)
    local attempts, payload = 0, raw
    if ok and type(value) == 'table' then
      if value._zynclick_retry_v1 == true and type(value.payload) == 'string' then
        payload, attempts = value.payload, tonumber(value.attempts) or 0
      else
        attempts = tonumber(value.queue_attempts) or 0
      end
    end
    attempts = attempts + 1
    local envelope = cjson.encode({_zynclick_retry_v1 = true, payload = payload, attempts = attempts})
    if attempts >= tonumber(ARGV[1]) then
      redis.call('RPUSH', KEYS[4], envelope)
      redis.call('LTRIM', KEYS[4], -tonumber(ARGV[2]), -1)
    else
      redis.call('RPUSH', KEYS[1], envelope)
    end
  end
  redis.call('HDEL', KEYS[2], id)
  redis.call('ZREM', KEYS[3], id)
end
return #ids
"""
CLAIM = CLOCK + """
local value = redis.call('LPOP', KEYS[1])
if not value then return false end
redis.call('HSET', KEYS[2], ARGV[1], value)
redis.call('ZADD', KEYS[3], now + tonumber(ARGV[2]), ARGV[1])
return value
"""
RENEW = CLOCK + """
if redis.call('HEXISTS', KEYS[2], ARGV[1]) == 0 then return 0 end
redis.call('ZADD', KEYS[3], now + tonumber(ARGV[2]), ARGV[1])
return 1
"""
FINISH = """
if redis.call('HEXISTS', KEYS[2], ARGV[1]) == 0 then return 0 end
if ARGV[2] == 'retry' then redis.call('RPUSH', KEYS[1], ARGV[3]) end
if ARGV[2] == 'dead' then
  redis.call('RPUSH', KEYS[4], ARGV[3])
  redis.call('LTRIM', KEYS[4], -tonumber(ARGV[4]), -1)
end
redis.call('HDEL', KEYS[2], ARGV[1])
redis.call('ZREM', KEYS[3], ARGV[1])
return 1
"""


def unwrap(raw: str) -> str:
    value = json.loads(raw)
    if isinstance(value, dict) and value.get("_zynclick_retry_v1") is True and isinstance(value.get("payload"), str):
        return value["payload"]
    return raw


def next_attempt(raw: str) -> tuple[str, str]:
    try:
        value = json.loads(raw)
        if not isinstance(value, dict):
            raise ValueError("Invalid message")
        wrapped = value.get("_zynclick_retry_v1") is True and isinstance(value.get("payload"), str)
        prior = value.get("attempts" if wrapped else "queue_attempts", 0)
        attempts = (prior if type(prior) is int and prior >= 0 else 0) + 1
        payload = value["payload"] if wrapped else raw
        return ("dead" if attempts >= MAX_ATTEMPTS else "retry",
                json.dumps({"_zynclick_retry_v1": True, "payload": payload, "attempts": attempts}))
    except (ValueError, TypeError):
        return "dead", raw


async def enqueue(payload: str, limit: int) -> None:
    redis = await get_redis()
    async with redis.pipeline(transaction=True) as pipe:
        pipe.rpush(QUEUE, payload)
        pipe.ltrim(QUEUE, -limit, -1)
        await pipe.execute()


async def recover() -> int:
    redis = await get_redis()
    return int(await redis.eval(RECOVER, 4, *KEYS, MAX_ATTEMPTS, DEAD_LIMIT))


async def claim() -> tuple[str, str] | None:
    redis = await get_redis()
    token = str(uuid4())
    raw = await redis.eval(CLAIM, 3, *KEYS[:3], token, VISIBILITY_MS)
    return (token, raw) if isinstance(raw, str) else None


async def renew(token: str) -> bool:
    redis = await get_redis()
    return bool(await redis.eval(RENEW, 3, *KEYS[:3], token, VISIBILITY_MS))


async def finish(token: str, outcome: str, payload: str = "") -> bool:
    redis = await get_redis()
    return bool(await redis.eval(FINISH, 4, *KEYS, token, outcome, payload, DEAD_LIMIT))
