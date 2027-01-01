// Attempt every owned-resource cleanup, including when an earlier operation fails.
export async function cleanupAll(operations:Array<()=>Promise<unknown>>):Promise<unknown[]> {
  const failures:unknown[]=[];

  for(const operation of operations)try{await operation();}catch(error){failures.push(error);}

  return failures;
}
