prelude
import Init.Prelude
import Init.Notation
import Init.Tactics
axiom spike_assumption : (2 : Nat) + 3 = 5
theorem spike_add : (2 : Nat) + 3 = 5 := spike_assumption
#check spike_add
#print axioms spike_add
