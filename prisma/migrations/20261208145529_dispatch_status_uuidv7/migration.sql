-- AlterEnum
ALTER TYPE "MessageStatus" ADD VALUE 'DISPATCHED';

-- UUIDv7 (time-ordered) for message ids generated in SQL at campaign plan time (ADR-0002).
-- PostgreSQL 16 has no built-in uuidv7(); this is the standard RFC 9562 construction.
CREATE OR REPLACE FUNCTION uuidv7() RETURNS uuid
LANGUAGE sql VOLATILE
AS $$
  SELECT encode(
    set_bit(
      set_bit(
        overlay(uuid_send(gen_random_uuid())
                placing substring(int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
                FROM 1 FOR 6),
        52, 1),
      53, 1),
    'hex')::uuid
$$;
