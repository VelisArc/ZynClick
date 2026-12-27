# Advanced Ad Optimization AI Architecture

## Goal

Build a production-grade ad optimization system that improves delivery quality, CTR, conversion quality, fraud resistance, pacing, and placement quality over time without breaking trust, billing, or publisher experience.

This design is intentionally practical. It aims for continuous learning and aggressive optimization, but it does **not** assume unlimited model size, infinite retraining, or unbounded infrastructure. Instead, it uses layered online learning, offline retraining, strict guardrails, and measurable rollout gates.

## Current Base Already Present In This Repo

The current platform already has a meaningful optimization foundation:

- Online CTR scoring and confidence logic in [realtime-model.service.ts](/c:/Users/Mangal/Downloads/ZynClick-Network/backend/src/services/realtime-model.service.ts)
- Auction, ranking, placement influence, and event billing in [ad.service.ts](/c:/Users/Mangal/Downloads/ZynClick-Network/backend/src/services/ad.service.ts)
- Campaign/media-aware pricing in [campaign.service.ts](/c:/Users/Mangal/Downloads/ZynClick-Network/backend/src/services/campaign.service.ts)
- Campaign creative media metadata in [campaign.routes.ts](/c:/Users/Mangal/Downloads/ZynClick-Network/backend/src/routes/campaign.routes.ts)
- Image, GIF, and video asset upload pipeline in [upload.routes.ts](/c:/Users/Mangal/Downloads/ZynClick-Network/backend/src/routes/upload.routes.ts)

That means we are **not** starting from zero. The right next move is to separate responsibilities and evolve the current ranking stack into a service-based optimizer.

## Target System

```text
Client / Publisher Page
    ->
Ad Request API
    ->
Candidate Filter
    ->
Feature Builder
    ->
Online Ranking Service
    ->
Budget + Pacing Guard
    ->
Placement Policy + Safety Checks
    ->
Winning Ad Response

Impression / Click / Conversion / Viewability / Fraud Signals
    ->
Event Stream
    ->
Online Feature Store + Training Queue
    ->
Realtime Updater
    ->
Hourly Calibration Jobs
    ->
Offline Trainer
    ->
Model Registry
    ->
Canary / Shadow / Full Rollout
```

## Service Breakdown

### 1. Ad Request Gateway

Responsibility:

- Accept ad requests
- normalize device, geo, slot, page context, referrer, session, and interest hints
- assign request IDs and tracing IDs
- enforce rate limits and abuse controls

Keep this in the existing backend first, then split if traffic grows.

### 2. Candidate Retrieval Service

Responsibility:

- fetch eligible campaigns
- enforce campaign status, budget, payout, geo, device, platform, and publisher rules
- apply hard policy filters before ranking

This keeps ranking models focused on quality scoring, not rule enforcement.

### 3. Feature Builder

Responsibility:

- join request features with campaign features and ad unit features
- build real-time vectors for ranking
- assemble signals like:
  - campaign bid
  - historical CTR
  - trust score
  - conversion quality
  - viewability
  - media type
  - placement fit
  - frequency saturation
  - user interest match
  - page topic match
  - fraud risk

Recommended split:

- online features in Redis for low-latency counters
- durable aggregate features in Postgres
- batched training features in object storage / parquet later

### 4. Online Ranking Service

Responsibility:

- score each candidate in milliseconds
- optimize for multi-objective utility, not only CTR

Target score:

```text
score =
  expected_value
  * predicted_engagement
  * predicted_conversion_quality
  * viewability_lift
  * placement_fit
  * trust_multiplier
  * pacing_multiplier
  * exploration_bonus
  * media_quality_multiplier
  - fraud_penalty
  - fatigue_penalty
```

Model stack:

- Stage A: lightweight rules + fast linear / tree model for coarse ranking
- Stage B: richer ranker for top N candidates
- Stage C: placement policy chooses final mount behavior

Recommended early models:

- calibrated CTR model
- conversion quality model
- fraud probability model
- publisher yield model
- placement success model

### 5. Budget Pacing Controller

Responsibility:

- avoid overspending too early
- distribute spend smoothly across day and geo
- protect campaigns from bursty bad traffic

Core controls:

- hourly pacing targets
- minimum reserve budget
- confidence-aware bid throttling
- budget guard under fraud spikes

### 6. Placement Intelligence Service

Responsibility:

- decide best screen zone for an ad
- avoid repeated poor placements
- learn viewability and engagement by slot pattern

Signals:

- viewport depth
- container width/height
- lane / zone density
- scroll speed
- sticky vs inline performance
- historical viewability by placement class

This builds directly on the current placement logic already present in [ad.routes.ts](/c:/Users/Mangal/Downloads/ZynClick-Network/backend/src/routes/ad.routes.ts).

### 7. Creative Intelligence Layer

Responsibility:

- understand whether static, GIF, or video works best
- score creative quality before heavy delivery
- learn creative fatigue and rotation needs

Signals:

- media type
- aspect ratio
- render fit
- dwell time
- mute/autoplay completion
- repeated exposure decay
- CTA interaction quality

Future extensions:

- creative embedding model
- OCR / text density signals
- brand safety vision classifier
- duplicate creative detection

### 8. Fraud and Safety Guardrail Service

Responsibility:

- reduce fake clicks, bot traffic, bad placements, and policy violations
- block optimization from learning the wrong lessons

Signals:

- impossible CTR bursts
- repeated IP / session patterns
- click-to-view mismatch
- low dwell / bounce clusters
- suspicious referrer chains
- ad slot manipulation

Rule:

The optimizer must never train directly on raw clicks without trust weighting.

### 9. Event Ingestion Pipeline

Responsibility:

- capture impressions, clicks, conversions, viewability, hover, dwell, close, scroll, fraud labels
- write low-latency updates for the online learner
- write durable events for batch retraining

Recommended event classes:

- `ad_request`
- `ad_render`
- `viewable_impression`
- `click`
- `landing_quality`
- `conversion`
- `fraud_flag`
- `creative_feedback`
- `placement_feedback`

### 10. Model Registry and Rollout Controller

Responsibility:

- version models
- store metrics and training data ranges
- canary models safely
- instant rollback on regression

Rollout modes:

- shadow
- 1% canary
- 10% controlled
- 50% staged
- 100% full rollout

## Learning Loops

### Realtime Loop

Every impression and trusted click updates online counters and fast weights.

Use for:

- campaign cold-start correction
- freshness adaptation
- slot saturation response
- short-term traffic shifts

Target latency:

- under 100 ms update budget off the request path

### Hourly Loop

Run calibration and aggregation jobs every hour.

Use for:

- CTR calibration
- trust recalibration
- pacing adjustments
- anomaly detection

### Daily Loop

Run a fuller training pipeline every day.

Use for:

- offline ranking model refresh
- fraud model refresh
- placement priors refresh
- creative quality priors refresh

### Weekly Loop

Use for:

- feature pruning
- model comparison
- drift review
- geo/device/publisher segment review

## Recommended Data Contracts

### Online feature groups

- request context
- user/session context
- campaign state
- publisher/ad unit state
- placement state
- creative/media state
- trust/fraud state

### Labels

- click
- trusted_click
- viewable_impression
- high_quality_visit
- conversion
- payout_safe_revenue
- fraud_rejected

### Important principle

Do not optimize only for CTR.

Primary business label should be a weighted quality objective such as:

```text
quality_value =
  click_weight
  + trusted_click_weight
  + conversion_weight
  + viewability_weight
  + revenue_weight
  - fraud_weight
  - bounce_penalty
  - fatigue_penalty
```

## Infra Plan

### Phase 1: Strong single-stack architecture

Keep inside the current app, but isolate modules:

- `ranking/`
- `features/`
- `fraud/`
- `pacing/`
- `training/`

Infra:

- backend API
- Postgres
- Redis
- scheduled workers

This is enough for early production and moderate traffic.

### Phase 2: Split critical services

Create separate deployable services:

- `optimizer-api`
- `feature-worker`
- `training-worker`
- `fraud-worker`

Infra additions:

- message queue
- object storage for training datasets
- model registry bucket

### Phase 3: High-scale global architecture

Infra:

- regional inference replicas
- Kafka or Redpanda event stream
- online feature store
- warehouse / lakehouse
- GPU training jobs only where justified

Do not move to this phase until request volume and revenue justify the complexity.

## Suggested Model Strategy

### Short term

- continue with the current online model
- add calibration, richer labels, and trust weighting

### Mid term

- replace pure heuristic scoring with blended learning-to-rank
- use bandit exploration for candidate diversity

### Long term

- multi-objective ranking
- placement policy learning
- creative/media policy learning

Recommended progression:

1. logistic / calibrated linear online model
2. gradient-boosted trees offline ranker
3. contextual bandit for exploration
4. limited reinforcement learning only after stable labels and simulator quality exist

## Guardrails

### Hard non-negotiables

- no delivery if policy rules fail
- no billing optimization from untrusted clicks
- no model rollout without canary metrics
- no self-training loop without drift monitoring
- no unlimited parameter growth
- no always-on retraining on the request thread

### Why

Without guardrails, the system will optimize toward noisy traffic, bad placements, accidental fraud, and broken publisher UX.

## Core Metrics

Business metrics:

- eCPM
- net revenue
- publisher RPM
- campaign spend completion
- conversion quality

Model metrics:

- AUC
- log loss
- calibration error
- lift vs control
- exploration regret

Experience metrics:

- latency
- viewability
- ad fatigue
- bounce after click
- placement stability

Trust metrics:

- invalid click rate
- fraud rejection rate
- complaint rate
- policy violation rate

## Rollout Plan For This Repo

### Step 1

Harden the current optimizer:

- move scoring and billing feature extraction into cleaner modules
- persist richer training events
- add calibration job
- add model health metrics endpoint

### Step 2

Add optimizer worker:

- consume impression and click events
- update Redis online features
- refresh campaign priors hourly

### Step 3

Add offline trainer:

- train daily ranked datasets
- compare challenger vs champion
- save model metadata

### Step 4

Add placement intelligence:

- zone performance memory
- viewability priors
- device/layout-specific slot policy

### Step 5

Add creative intelligence:

- static vs GIF vs video performance policy
- fatigue and rotation control
- quality score before launch

## Honest Constraints

This can become extremely strong, but there are practical limits:

- no real system should allow unbounded model growth
- no serious platform should learn from every event without filtering
- no trustworthy optimizer should bypass pacing, fraud, and policy guardrails
- no one can responsibly promise "better than Google Ads" without sustained traffic, data quality, and measured market lift

The right target is:

- faster adaptation
- cleaner quality filters
- stronger placement intelligence
- better creative/media optimization
- better publisher yield with safer billing

If we do that well, the system can become genuinely competitive and differentiated.

## Recommended Next Implementation Slice

If we build this next, the best immediate work package is:

1. add optimizer event tables and feature snapshots
2. add hourly calibration worker
3. add model health/admin diagnostics page
4. split ranking score into explainable components
5. add shadow-ranking mode before live rollout

That is the safest path from the current codebase to a serious enterprise-grade optimization AI stack.
