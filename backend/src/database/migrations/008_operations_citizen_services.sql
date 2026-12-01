
-- Migration 008: Operations and citizen services
-- Historical simulation evidence is separate from application workflows.

CREATE TABLE operations.history_sources (
    source_id TEXT PRIMARY KEY,
    source_version TEXT NOT NULL,
    source_path TEXT NOT NULL,
    provenance JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_synthetic BOOLEAN NOT NULL DEFAULT TRUE CHECK (is_synthetic),
    real_world_validation BOOLEAN NOT NULL DEFAULT FALSE
        CHECK (NOT real_world_validation),
    imported_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE operations.failure_events (
    source_id TEXT NOT NULL
        REFERENCES operations.history_sources(source_id),
    event_id TEXT NOT NULL,
    network_id TEXT NOT NULL,
    pipe_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    start_date DATE NOT NULL,
    planned_recovery_date DATE NOT NULL,
    repair_days_after_onset INTEGER NOT NULL
        CHECK (repair_days_after_onset >= 0),
    is_synthetic BOOLEAN NOT NULL CHECK (is_synthetic),

    PRIMARY KEY (source_id, event_id),

    UNIQUE (source_id, event_id, network_id, pipe_id),

    FOREIGN KEY (network_id, pipe_id)
        REFERENCES network.pipes(network_id, pipe_id),

    CHECK (planned_recovery_date >= start_date)
);

CREATE TABLE operations.maintenance_history (
    source_id TEXT NOT NULL
        REFERENCES operations.history_sources(source_id),
    work_id TEXT NOT NULL,
    network_id TEXT NOT NULL,
    pipe_id TEXT NOT NULL,
    event_id TEXT,
    work_type TEXT NOT NULL,
    start_date DATE NOT NULL,
    planned_completion_date DATE NOT NULL,
    is_synthetic BOOLEAN NOT NULL CHECK (is_synthetic),

    PRIMARY KEY (source_id, work_id),

    UNIQUE (source_id, work_id, event_id),

    FOREIGN KEY (network_id, pipe_id)
        REFERENCES network.pipes(network_id, pipe_id),

    FOREIGN KEY (source_id, event_id, network_id, pipe_id)
        REFERENCES operations.failure_events
        (source_id, event_id, network_id, pipe_id),

    CHECK (planned_completion_date >= start_date)
);

CREATE TABLE citizen.synthetic_profiles (
    citizen_id TEXT PRIMARY KEY,
    network_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    zone_id TEXT NOT NULL,
    x_coordinate_m DOUBLE PRECISION NOT NULL,
    y_coordinate_m DOUBLE PRECISION NOT NULL,
    is_synthetic BOOLEAN NOT NULL CHECK (is_synthetic),

    FOREIGN KEY (network_id, node_id)
        REFERENCES network.nodes(network_id, node_id),

    FOREIGN KEY (network_id, zone_id)
        REFERENCES network.zones(network_id, zone_id)
);

CREATE TABLE citizen.historical_complaints (
    complaint_id TEXT PRIMARY KEY,
    scenario_id TEXT NOT NULL,
    split TEXT NOT NULL
        CHECK (split IN ('train', 'validation', 'test')),
    citizen_id TEXT NOT NULL
        REFERENCES citizen.synthetic_profiles(citizen_id),
    network_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    zone_id TEXT NOT NULL,
    x_coordinate_m DOUBLE PRECISION NOT NULL,
    y_coordinate_m DOUBLE PRECISION NOT NULL,
    category TEXT NOT NULL CHECK (category IN (
        'no_water', 'low_pressure', 'water_quality',
        'irregular_supply', 'visible_leakage'
    )),
    reported_at_ist TIMESTAMPTZ NOT NULL,
    priority_assumed TEXT NOT NULL
        CHECK (priority_assumed IN ('high', 'medium')),
    status TEXT NOT NULL CHECK (status IN (
        'submitted', 'under_review', 'assigned',
        'in_progress', 'closed'
    )),
    evidence_basis TEXT NOT NULL,
    pipe_id TEXT,
    event_id TEXT,
    failure_source_id TEXT,
    is_synthetic BOOLEAN NOT NULL CHECK (is_synthetic),

    FOREIGN KEY (network_id, node_id)
        REFERENCES network.nodes(network_id, node_id),

    FOREIGN KEY (network_id, zone_id)
        REFERENCES network.zones(network_id, zone_id),

    FOREIGN KEY (network_id, pipe_id)
        REFERENCES network.pipes(network_id, pipe_id),

    FOREIGN KEY (
        failure_source_id, event_id, network_id, pipe_id
    ) REFERENCES operations.failure_events (
        source_id, event_id, network_id, pipe_id
    ),

    CHECK (
        (event_id IS NULL AND failure_source_id IS NULL)
        OR
        (event_id IS NOT NULL AND pipe_id IS NOT NULL
         AND failure_source_id IS NOT NULL)
    )
);

CREATE TABLE citizen.historical_status_history (
    complaint_id TEXT NOT NULL
        REFERENCES citizen.historical_complaints(complaint_id),
    sequence INTEGER NOT NULL CHECK (sequence >= 0),
    status TEXT NOT NULL CHECK (status IN (
        'submitted', 'under_review', 'assigned',
        'in_progress', 'closed'
    )),
    timestamp_ist TIMESTAMPTZ NOT NULL,
    is_synthetic BOOLEAN NOT NULL CHECK (is_synthetic),

    PRIMARY KEY (complaint_id, sequence)
);

CREATE TABLE citizen.historical_maintenance_links (
    complaint_id TEXT NOT NULL
        REFERENCES citizen.historical_complaints(complaint_id),
    source_id TEXT NOT NULL,
    work_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    link_type TEXT NOT NULL,
    is_synthetic BOOLEAN NOT NULL CHECK (is_synthetic),

    PRIMARY KEY (complaint_id, source_id, work_id),

    FOREIGN KEY (source_id, work_id, event_id)
        REFERENCES operations.maintenance_history
        (source_id, work_id, event_id)
);

-- Application-created records begin here.
-- Application-created does not mean real municipal deployment.

CREATE TABLE operations.work_orders (
    work_order_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    network_id TEXT NOT NULL,
    pipe_id TEXT NOT NULL,
    title TEXT NOT NULL CHECK (length(trim(title)) > 0),
    description TEXT NOT NULL,
    work_type TEXT NOT NULL CHECK (work_type IN (
        'inspection', 'preventive', 'corrective'
    )),
    priority TEXT NOT NULL CHECK (priority IN (
        'low', 'medium', 'high', 'critical'
    )),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
        'pending', 'assigned', 'in_progress',
        'completed', 'cancelled'
    )),
    created_by BIGINT NOT NULL REFERENCES auth.users(user_id),
    scheduled_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    is_demonstration BOOLEAN NOT NULL DEFAULT TRUE
        CHECK (is_demonstration),

    FOREIGN KEY (network_id, pipe_id)
        REFERENCES network.pipes(network_id, pipe_id),

    CHECK (
        (status = 'completed' AND completed_at IS NOT NULL)
        OR
        (status <> 'completed' AND completed_at IS NULL)
    )
);

CREATE TABLE operations.work_order_assignments (
    assignment_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    work_order_id BIGINT NOT NULL
        REFERENCES operations.work_orders(work_order_id),
    engineer_id BIGINT NOT NULL REFERENCES auth.users(user_id),
    assigned_by BIGINT NOT NULL REFERENCES auth.users(user_id),
    assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended_at TIMESTAMPTZ,

    CHECK (ended_at IS NULL OR ended_at >= assigned_at)
);

CREATE UNIQUE INDEX uq_active_work_assignment
ON operations.work_order_assignments(work_order_id)
WHERE ended_at IS NULL;

CREATE TABLE operations.work_order_history (
    history_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    work_order_id BIGINT NOT NULL
        REFERENCES operations.work_orders(work_order_id),
    previous_status TEXT CHECK (previous_status IN (
        'pending', 'assigned', 'in_progress',
        'completed', 'cancelled'
    )),
    new_status TEXT NOT NULL CHECK (new_status IN (
        'pending', 'assigned', 'in_progress',
        'completed', 'cancelled'
    )),
    changed_by BIGINT NOT NULL REFERENCES auth.users(user_id),
    remarks TEXT,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CHECK (previous_status IS DISTINCT FROM new_status)
);

CREATE TABLE operations.inspections (
    inspection_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    work_order_id BIGINT NOT NULL
        REFERENCES operations.work_orders(work_order_id),
    inspected_by BIGINT NOT NULL REFERENCES auth.users(user_id),
    findings TEXT NOT NULL CHECK (length(trim(findings)) > 0),
    condition_assessment TEXT NOT NULL CHECK (
        condition_assessment IN (
            'good', 'fair', 'poor', 'critical', 'unknown'
        )
    ),
    follow_up_required BOOLEAN NOT NULL,
    inspected_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE operations.approvals (
    approval_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    requested_by BIGINT NOT NULL REFERENCES auth.users(user_id),
    recommendation_type TEXT NOT NULL CHECK (
        recommendation_type IN (
            'maintenance', 'redistribution', 'pump_adjustment'
        )
    ),
    recommendation_reference JSONB NOT NULL,
    decision TEXT NOT NULL DEFAULT 'pending' CHECK (
        decision IN ('pending', 'approved', 'rejected')
    ),
    reviewed_by BIGINT REFERENCES auth.users(user_id),
    review_notes TEXT,
    requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    reviewed_at TIMESTAMPTZ,
    physical_control_executed BOOLEAN NOT NULL DEFAULT FALSE
        CHECK (NOT physical_control_executed),

    CHECK (
        (decision = 'pending'
         AND reviewed_by IS NULL AND reviewed_at IS NULL)
        OR
        (decision IN ('approved', 'rejected')
         AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
    ),

    CHECK (reviewed_at IS NULL OR reviewed_at >= requested_at)
);

CREATE TABLE operations.audit_log (
    audit_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_user_id BIGINT REFERENCES auth.users(user_id),
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE citizen.complaints (
    complaint_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES auth.users(user_id),
    network_id TEXT NOT NULL,
    zone_id TEXT NOT NULL,
    node_id TEXT,
    category TEXT NOT NULL CHECK (category IN (
        'no_water', 'low_pressure', 'water_quality',
        'irregular_supply', 'visible_leakage', 'other'
    )),
    description TEXT NOT NULL
        CHECK (length(trim(description)) > 0),
    priority TEXT NOT NULL DEFAULT 'medium'
        CHECK (priority IN ('low', 'medium', 'high', 'critical')),
    status TEXT NOT NULL DEFAULT 'submitted' CHECK (
        status IN (
            'submitted', 'under_review', 'assigned',
            'in_progress', 'closed'
        )
    ),
    x_coordinate_m DOUBLE PRECISION,
    y_coordinate_m DOUBLE PRECISION,
    latitude DOUBLE PRECISION CHECK (latitude BETWEEN -90 AND 90),
    longitude DOUBLE PRECISION CHECK (longitude BETWEEN -180 AND 180),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_at TIMESTAMPTZ,
    is_demonstration BOOLEAN NOT NULL DEFAULT TRUE
        CHECK (is_demonstration),

    FOREIGN KEY (network_id, zone_id)
        REFERENCES network.zones(network_id, zone_id),

    FOREIGN KEY (network_id, node_id)
        REFERENCES network.nodes(network_id, node_id),

    CHECK ((latitude IS NULL) = (longitude IS NULL)),

    CHECK ((x_coordinate_m IS NULL) = (y_coordinate_m IS NULL)),

    CHECK (
        (status = 'closed' AND closed_at IS NOT NULL)
        OR
        (status <> 'closed' AND closed_at IS NULL)
    )
);

CREATE TABLE citizen.complaint_attachments (
    attachment_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    complaint_id BIGINT NOT NULL
        REFERENCES citizen.complaints(complaint_id),
    uploaded_by BIGINT NOT NULL REFERENCES auth.users(user_id),
    storage_key TEXT NOT NULL UNIQUE,
    mime_type TEXT NOT NULL CHECK (
        mime_type IN ('image/jpeg', 'image/png', 'image/webp')
    ),
    size_bytes BIGINT NOT NULL
        CHECK (size_bytes BETWEEN 1 AND 5242880),
    sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE citizen.complaint_status_history (
    history_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    complaint_id BIGINT NOT NULL
        REFERENCES citizen.complaints(complaint_id),
    previous_status TEXT CHECK (previous_status IN (
        'submitted', 'under_review', 'assigned',
        'in_progress', 'closed'
    )),
    new_status TEXT NOT NULL CHECK (new_status IN (
        'submitted', 'under_review', 'assigned',
        'in_progress', 'closed'
    )),
    changed_by BIGINT NOT NULL REFERENCES auth.users(user_id),
    remarks TEXT,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CHECK (previous_status IS DISTINCT FROM new_status)
);

CREATE TABLE citizen.complaint_work_orders (
    complaint_id BIGINT NOT NULL
        REFERENCES citizen.complaints(complaint_id),
    work_order_id BIGINT NOT NULL
        REFERENCES operations.work_orders(work_order_id),
    linked_by BIGINT NOT NULL REFERENCES auth.users(user_id),
    linked_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    PRIMARY KEY (complaint_id, work_order_id)
);

-- Application query indexes.

CREATE INDEX idx_failure_pipe_date
ON operations.failure_events(network_id, pipe_id, start_date);

CREATE INDEX idx_maintenance_pipe_date
ON operations.maintenance_history(network_id, pipe_id, start_date);

CREATE INDEX idx_historical_complaint_zone
ON citizen.historical_complaints(network_id, zone_id, reported_at_ist);

CREATE INDEX idx_work_order_status
ON operations.work_orders(status, priority, created_at);

CREATE INDEX idx_engineer_assignments
ON operations.work_order_assignments(engineer_id, ended_at);

CREATE INDEX idx_work_order_history
ON operations.work_order_history(work_order_id, changed_at);

CREATE INDEX idx_inspection_work_order
ON operations.inspections(work_order_id);

CREATE INDEX idx_approval_decision
ON operations.approvals(decision, requested_at);

CREATE INDEX idx_audit_entity
ON operations.audit_log(entity_type, entity_id, occurred_at);

CREATE INDEX idx_citizen_complaint_owner
ON citizen.complaints(user_id, created_at);

CREATE INDEX idx_citizen_complaint_status
ON citizen.complaints(status, priority, created_at);

CREATE INDEX idx_complaint_attachments
ON citizen.complaint_attachments(complaint_id);

CREATE INDEX idx_complaint_status_history
ON citizen.complaint_status_history(complaint_id, changed_at);

CREATE INDEX idx_complaint_work_order_reverse
ON citizen.complaint_work_orders(work_order_id);
