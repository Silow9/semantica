-- 注塑流程库。内容与「注塑流程」图谱一致，不引用 EAM 原表。
-- 编码用英文，名称用图谱里的节点名，方便按节点名过滤。

CREATE TABLE workshop (
    code text PRIMARY KEY,
    name text NOT NULL UNIQUE,
    total_machines integer NOT NULL,
    running_machines integer NOT NULL,
    idle_machines integer NOT NULL,
    max_rate_per_machine_per_min integer NOT NULL,
    unit text NOT NULL
);

CREATE TABLE machine_group (
    code text PRIMARY KEY,
    name text NOT NULL UNIQUE,
    workshop_code text NOT NULL REFERENCES workshop (code),
    machine_count integer NOT NULL,
    status text NOT NULL
);

CREATE TABLE injection_machine (
    machine_no integer PRIMARY KEY,
    name text NOT NULL UNIQUE,
    group_code text NOT NULL REFERENCES machine_group (code),
    status text NOT NULL,
    max_rate_per_min integer NOT NULL
);

CREATE TABLE process_stage (
    code text PRIMARY KEY,
    name text NOT NULL UNIQUE,
    workshop_code text NOT NULL REFERENCES workshop (code),
    sequence integer NOT NULL UNIQUE
);

CREATE TABLE process_step (
    sequence integer PRIMARY KEY,
    name text NOT NULL UNIQUE,
    stage_code text NOT NULL REFERENCES process_stage (code)
);

CREATE TABLE capacity (
    code text PRIMARY KEY,
    name text NOT NULL UNIQUE,
    workshop_code text NOT NULL REFERENCES workshop (code),
    group_code text REFERENCES machine_group (code),
    machines integer NOT NULL,
    rate_per_min integer NOT NULL,
    rate_per_hour integer NOT NULL,
    description text NOT NULL
);

CREATE TABLE material (
    code text PRIMARY KEY,
    name text NOT NULL UNIQUE
);

CREATE TABLE tooling (
    code text PRIMARY KEY,
    name text NOT NULL UNIQUE
);

CREATE TABLE quality_standard (
    code text PRIMARY KEY,
    name text NOT NULL UNIQUE
);

CREATE TABLE product (
    code text PRIMARY KEY,
    name text NOT NULL UNIQUE,
    unit text NOT NULL
);

CREATE TABLE step_resource (
    step_sequence integer NOT NULL REFERENCES process_step (sequence),
    relation text NOT NULL,
    resource_kind text NOT NULL,
    resource_code text NOT NULL,
    resource_name text NOT NULL,
    PRIMARY KEY (step_sequence, relation, resource_kind, resource_code)
);

INSERT INTO workshop (code, name, total_machines, running_machines, idle_machines, max_rate_per_machine_per_min, unit)
VALUES ('main', '注塑车间', 43, 36, 7, 26, '件/分钟');

INSERT INTO machine_group (code, name, workshop_code, machine_count, status)
VALUES
    ('running', '运行机组', 'main', 36, 'running'),
    ('idle', '备用机组', 'main', 7, 'idle');

INSERT INTO injection_machine (machine_no, name, group_code, status, max_rate_per_min)
SELECT
    machine_no,
    '注塑机-' || lpad(machine_no::text, 2, '0'),
    CASE WHEN machine_no <= 36 THEN 'running' ELSE 'idle' END,
    CASE WHEN machine_no <= 36 THEN 'running' ELSE 'idle' END,
    26
FROM generate_series(1, 43) AS machine_no;

INSERT INTO process_stage (code, name, workshop_code, sequence)
VALUES
    ('preprocess', '前处理', 'main', 1),
    ('molding', '注塑成型', 'main', 2),
    ('postprocess', '后处理', 'main', 3);

INSERT INTO process_step (sequence, name, stage_code)
VALUES
    (1, '原料检验', 'preprocess'),
    (2, '原料干燥', 'preprocess'),
    (3, '配色混料', 'preprocess'),
    (4, '上料', 'preprocess'),
    (5, '合模', 'molding'),
    (6, '注射填充', 'molding'),
    (7, '保压', 'molding'),
    (8, '冷却定型', 'molding'),
    (9, '开模', 'molding'),
    (10, '顶出取件', 'molding'),
    (11, '去浇口修边', 'postprocess'),
    (12, '成品检验', 'postprocess'),
    (13, '包装入库', 'postprocess');

INSERT INTO capacity (code, name, workshop_code, group_code, machines, rate_per_min, rate_per_hour, description)
VALUES
    ('current', '当前产能', 'main', 'running', 36, 936, 56160, '36 台运行 × 26 件/分钟 = 936 件/分钟'),
    ('full', '满负荷产能', 'main', 'idle', 43, 1118, 67080, '43 台全开 × 26 件/分钟 = 1118 件/分钟');

INSERT INTO material (code, name)
VALUES
    ('pellet', '塑料粒子'),
    ('masterbatch', '色母粒');

INSERT INTO tooling (code, name)
VALUES ('mold', '注塑模具');

INSERT INTO quality_standard (code, name)
VALUES ('qc', '质检标准');

INSERT INTO product (code, name, unit)
VALUES ('finished', '注塑产品', '件');

INSERT INTO step_resource (step_sequence, relation, resource_kind, resource_code, resource_name)
VALUES
    (2, 'uses', 'material', 'pellet', '塑料粒子'),
    (3, 'uses', 'material', 'masterbatch', '色母粒'),
    (5, 'uses', 'tooling', 'mold', '注塑模具'),
    (1, 'follows', 'standard', 'qc', '质检标准'),
    (12, 'follows', 'standard', 'qc', '质检标准'),
    (13, 'outputs', 'product', 'finished', '注塑产品');
