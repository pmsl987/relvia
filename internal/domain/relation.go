package domain

// RelationType is the cardinality of a manual relation.
type RelationType string

const (
	RelationTypeOneToMany  RelationType = "1:N"
	RelationTypeOneToOne   RelationType = "1:1"
	RelationTypeManyToMany RelationType = "N:N"
)

// Relation is a manually defined column-level edge between two
// endpoints; each endpoint carries its own connection, so relations can
// cross schemas and instances. The edge is undirected: from/to is pure
// storage order, and each endpoint's cardinality is explicit (from_card
// / to_card) — type is derived for display only. The coordinate system
// uses structural identifiers only — physical addresses never appear
// here (D15).
type Relation struct {
	ID               string       `json:"id"`
	FromConnectionID string       `json:"from_connection_id"`
	FromSchema       string       `json:"from_schema"`
	FromTable        string       `json:"from_table"`
	FromColumn       string       `json:"from_column"`
	FromCard         string       `json:"from_card"`
	ToConnectionID   string       `json:"to_connection_id"`
	ToSchema         string       `json:"to_schema"`
	ToTable          string       `json:"to_table"`
	ToColumn         string       `json:"to_column"`
	ToCard           string       `json:"to_card"`
	Type             RelationType `json:"type"`
	Name             string       `json:"name"`
	Note             string       `json:"note"`
}

// DeriveType computes the display cardinality from the endpoint cards.
func DeriveType(fromCard, toCard string) RelationType {
	if fromCard == toCard {
		if fromCard == "1" {
			return RelationTypeOneToOne
		}
		return RelationTypeManyToMany
	}
	return RelationTypeOneToMany
}

// RelationListRequest asks for all relations (the canvas is global).
type RelationListRequest struct{}

// RelationLookupRequest asks for the unified edge set (manual relations
// ∪ declared foreign keys, canvas-global).
type RelationLookupRequest struct{}

// LookupEdge is one edge of the unified set: a manual relation or a
// declared foreign key. FK edges carry the owning connection on both
// endpoints; a manual relation overrides an FK on the same column pair
// (user intent wins), the service deduplicates before returning.
type LookupEdge struct {
	Source string `json:"source"` // "manual" | "fk"

	// Manual-relation fields (empty on FK edges).
	ID       string       `json:"id,omitempty"`
	Type     RelationType `json:"type,omitempty"`
	Name     string       `json:"name,omitempty"`
	FromCard string       `json:"from_card,omitempty"`
	ToCard   string       `json:"to_card,omitempty"`

	// Endpoints (both kinds); FK edges are implicitly N (from) : 1 (to).
	FromConnectionID string `json:"from_connection_id"`
	FromSchema       string `json:"from_schema"`
	FromTable        string `json:"from_table"`
	FromColumn       string `json:"from_column"`
	ToConnectionID   string `json:"to_connection_id"`
	ToSchema         string `json:"to_schema"`
	ToTable          string `json:"to_table"`
	ToColumn         string `json:"to_column"`
}

// RelationDeleteRequest names a relation by ID.
type RelationDeleteRequest struct {
	ID string `json:"id"`
}

// RelationLayoutRequest reads or writes the global ER canvas layout.
// With Positions → save; without → read.
type RelationLayoutRequest struct {
	Positions string `json:"positions,omitempty"`
}

// RelationLayoutResponse carries the ER canvas positions JSON.
type RelationLayoutResponse struct {
	Positions string `json:"positions"`
}
