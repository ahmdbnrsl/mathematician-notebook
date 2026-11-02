prelude
-- Deliberately different source identity with otherwise valid-looking evidence.
import Init.Notation
import Init.Tactics
theorem spike_add : (2 : Nat) + 3 = 5 := rfl
#check spike_add
#print axioms spike_add
