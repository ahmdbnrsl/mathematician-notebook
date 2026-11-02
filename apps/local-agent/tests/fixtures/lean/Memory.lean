-- Deliberately imports the default Init closure to exercise the unchanged job limit.
theorem spike_add : (2 : Nat) + 3 = 5 := rfl
#check spike_add
#print axioms spike_add
