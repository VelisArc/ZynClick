// ── ENTERPRISE ARCHITECTURE: Big Data Pipeline (Kafka & ClickHouse) ──
// This file is the upgraded replacement for Redis INCR / PostgreSQL bottlenecks.
// It acts as the gateway for 1 Billion+ daily impressions/clicks streaming.

import { Kafka, Producer } from 'kafkajs';

let kafka: Kafka | null = null;
let producer: Producer | null = null;

export async function initKafkaProducer() {
    if (!process.env.KAFKA_BROKERS) {
        // Fallback for development/MVP
        // console.warn("KAFKA_BROKERS not defined, skipping Kafka initialization.");
        return;
    }

    try {
        kafka = new Kafka({
            clientId: 'zynclick-delivery-edge',
            brokers: process.env.KAFKA_BROKERS.split(','),
            retry: {
                initialRetryTime: 100,
                retries: 5
            }
        });

        const candidate = kafka.producer({
            allowAutoTopicCreation: true,
            transactionTimeout: 30000
        });

        await candidate.connect();
        producer = candidate;
        console.log('[Kafka] Producer connected successfully.');
    } catch (_err) {
        console.error('[Kafka] Failed to connect producer:', _err);
    }
}

export async function closeKafkaProducer(): Promise<void> {
    const activeProducer = producer;
    producer = null;
    kafka = null;
    if (activeProducer) {
        await activeProducer.disconnect();
    }
}

export interface AdEventPayload {
    campaign_id: string;
    ad_unit_id: string;
    event_type: 'impression' | 'click' | 'viewable_impression' | 'conversion';
    visitor_id: string;
    network_user_key: string;
    ip_address: string;
    user_agent: string;
    timestamp: number;
    fraud_score?: number;
}

export async function streamAdEvent(event: AdEventPayload) {
    if (!producer) {
        // If Kafka is offline, implement circuit breaker to memory/Redis fallback
        return false;
    }

    try {
        await producer.send({
            topic: 'ad-delivery-events',
            messages: [
                {
                    key: event.campaign_id, // Partition by campaign for aggregation
                    value: JSON.stringify(event),
                    timestamp: String(Date.now()),
                }
            ],
            // acks: 0 = Fire & Forget (Low latency), acks: 1 = Leader Ack, acks: 'all' = Strict
            acks: 1 
        });
        return true;
    } catch {
        // console.error('[Kafka] Event stream failed:', err);
        return false;
    }
}
