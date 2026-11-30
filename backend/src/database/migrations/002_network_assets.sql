ALTER TABLE network.nodes ADD COLUMN population integer NOT NULL DEFAULT 0 CHECK(population>=0), ADD COLUMN base_demand_lps double precision NOT NULL DEFAULT 0 CHECK(base_demand_lps>=0);
CREATE TABLE network.pumps (
 network_id text NOT NULL REFERENCES network.networks,
 pump_id text NOT NULL,
 start_node_id text NOT NULL,
 end_node_id text NOT NULL,
 initial_status text NOT NULL,
 base_speed double precision NOT NULL CHECK(base_speed>=0),
 PRIMARY KEY(network_id,pump_id),
 FOREIGN KEY(network_id,start_node_id) REFERENCES network.nodes,
 FOREIGN KEY(network_id,end_node_id) REFERENCES network.nodes,
 CHECK(start_node_id<>end_node_id)
);
ALTER TABLE network.sources ADD CONSTRAINT sources_pump_fk FOREIGN KEY(network_id,pump_id) REFERENCES network.pumps;
