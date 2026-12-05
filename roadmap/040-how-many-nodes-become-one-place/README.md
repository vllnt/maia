## How many Nodes become one place (v1)

A client holds one scoped credential per Node (N3). The SDK fans out reads and subscriptions and
merges them for display; every write goes to the one Node that owns the target, and that Node
writes the receipt. Each Node stays the authority for its own Sessions, and a person is a principal
on each Node they connect to. There is no control Node and no shared state plane in v1 (D-228).

