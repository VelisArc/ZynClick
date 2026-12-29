import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

const PROTO_PATH = join(__dirname, '../../proto/deepctr.proto');

// ── ENTERPRISE ARCHITECTURE: gRPC Performance Upgrade ──
// This client replaces the HTTP/REST bottleneck for 10x throughput.
// It uses multiplexing and HTTP/2 under the hood.

const packageDefinition = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true,
});

const protoDescriptor = grpc.loadPackageDefinition(packageDefinition) as any;
const deepctr = protoDescriptor.deepctr;

let client: any = null;

export function getGrpcClient() {
    if (!client) {
        const aiEngineUrl = process.env.AI_ENGINE_GRPC_URL || '127.0.0.1:50051';
        const caPath = process.env.AI_GRPC_CA_CERT?.trim();
        const local = /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/i.test(aiEngineUrl) || aiEngineUrl.startsWith('unix:');
        if (!local && !caPath) throw new Error('Non-local AI gRPC requires AI_GRPC_CA_CERT');
        const credentials = caPath
            ? grpc.credentials.createSsl(readFileSync(caPath))
            : grpc.credentials.createInsecure();
        client = new deepctr.CTRPredictor(aiEngineUrl, credentials);
    }
    return client;
}

export interface ScoreBatchInput {
    campaign_id: string;
    category: string;
    country: string;
    device_type: string;
    os: string;
    interest_tag: string;
    user_hour: number;
    budget_velocity: number;
    bid_amount: number;
}

export function scoreBatchGrpc(
    inputs: ScoreBatchInput[],
    variant = 'live',
    ucb_alpha_multiplier = 1.0
): Promise<any> {
    return new Promise((resolve, reject) => {
        const req = { inputs, variant, ucb_alpha_multiplier };
        const metadata = new grpc.Metadata();
        const key = process.env.AI_INTERNAL_API_KEY?.trim();
        if (key) metadata.set('x-zynclick-internal-key', key);
        // 50ms strict deadline for Enterprise RTB SLA
        const deadline = new Date(Date.now() + 50); 

        getGrpcClient().ScoreBatch(req, metadata, { deadline }, (err: any, response: any) => {
            if (err) return reject(err);
            resolve(response);
        });
    });
}
